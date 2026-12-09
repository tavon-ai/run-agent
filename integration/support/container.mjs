import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, writeFile, copyFile, cp, chmod, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { inferenceServer } from "./inference.mjs";
import { mcpHttpServer } from "./mcp-http.mjs";
import { profiles, agentFile } from "../fixtures/profiles.mjs";

const repository = fileURLToPath(new URL("../../", import.meta.url));

// Must be asynchronous: the host must serve inference/MCP while Docker runs.
export function command(args, { timeout = 60_000, cwd = repository } = {}) {
  return new Promise((resolve, reject) => {
    const grouped = process.platform !== "win32";
    const child = spawn("docker", args, { cwd, detached: grouped, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    const timer = setTimeout(() => {
      // Also terminate Docker CLI plugins; the named application container is
      // removed separately by cli()/suite cleanup through the daemon.
      try { grouped ? process.kill(-child.pid, "SIGKILL") : child.kill("SIGKILL"); } catch { /* Already exited. */ }
      reject(new Error(`Docker command timed out: ${args.slice(0, 3).join(" ")}`));
    }, timeout);
    child.stdout.on("data", (data) => { stdout = (stdout + data).slice(-1024 * 1024); });
    child.stderr.on("data", (data) => { stderr = (stderr + data).slice(-1024 * 1024); });
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}
export class Containers {
  constructor({ execute = command } = {}) { this.execute = execute; }
  async checked(args, options) {
    const result = await this.execute(args, options);
    if (result.code !== 0) throw new Error(`Docker ${args[0]} failed (${result.code}):\n${result.stderr}\n${result.stdout}`);
    return result.stdout.trim();
  }
  names = new Set();
  ownedImages = [];
  id = `run-agent-integration-${randomUUID()}`;
  async start() {
    try {
      try { await this.checked(["info"], { timeout: 15_000 }); }
      catch (error) { throw new Error("Container integration tests require a running Docker daemon; they are not silently skipped.", { cause: error }); }
      this.root = await mkdtemp(join(tmpdir(), "run-agent-container-"));
      this.inference = await inferenceServer({ host: "0.0.0.0" });
      this.mcp = await mcpHttpServer({ host: "0.0.0.0" });
      this.base = process.env.RUN_AGENT_TEST_IMAGE || `${this.id}:base`;
      if (!process.env.RUN_AGENT_TEST_IMAGE) {
        this.ownedImages.push(this.base);
        await this.checked(["build", "-t", this.base, "."], { timeout: 600_000 });
      }
      const context = join(this.root, "image");
      for (const dir of ["agents", "skills/fixture-skill", "fixtures"]) await mkdir(join(context, dir), { recursive: true });
      this.definitions = profiles(`http://host.docker.internal:${this.mcp.port}`);
      for (const [name, definition] of Object.entries(this.definitions)) {
        await mkdir(join(context, "profiles", name), { recursive: true });
        await writeFile(join(context, "profiles", name, `${name}.agent.md`), agentFile(definition));
      }
      await writeFile(join(context, "agents", "reviewer.agent.md"), agentFile(this.definitions.reviewer));
      await mkdir(join(context, "profiles", "plain"));
      await writeFile(join(context, "profiles/plain/plain.md"), agentFile({ name: "plain", tools: ["read"], body: "PLAIN_MD_INSTRUCTIONS" }));
      await writeFile(join(context, "skills/fixture-skill/SKILL.md"),
        "---\nname: fixture-skill\ndescription: Fixture skill for integration tests\n---\nSKILL_BODY_LOADED\n");
      await cp(join(repository, "examples/reviewer/skills/dependency-review"), join(context, "skills/dependency-review"), { recursive: true });
      for (const name of ["mcp-server.mjs", "tool.mjs"]) {
        await copyFile(join(repository, "integration/fixtures", name), join(context, "fixtures", name));
      }
      await copyFile(join(repository, "examples/reviewer/server.mjs"), join(context, "server.mjs"));
      await writeFile(join(context, "Dockerfile"), `FROM ${this.base}\nCOPY agents /app/agents\nCOPY profiles /app/profiles\nCOPY skills /app/skills\nCOPY fixtures /app/fixtures\nCOPY server.mjs /app/examples/reviewer/server.mjs\n`);
      this.image = `${this.id}:packaged`;
      this.ownedImages.push(this.image);
      await this.checked(["build", "-t", this.image, context], { timeout: 120_000 });
    } catch (error) {
      try { await this.close(); }
      catch (cleanupError) { throw new AggregateError([error, cleanupError], "Container setup and cleanup failed"); }
      throw error;
    }
  }
  reset() { this.inference.reset(); this.mcp.reset(); }
  async workspace() {
    const directory = await mkdtemp(join(this.root, "workspace-"));
    await chmod(directory, 0o777); // Non-root container user needs a disposable writable workspace.
    await writeFile(join(directory, "input.txt"), "WORKSPACE_READ_RESULT");
    return directory;
  }
  options(name, { env = {}, workspace, agents, image = this.image, entrypoint } = {}) {
    const settings = { RUNTIME: "copilot", PROVIDER: "anthropic", MODEL: "claude-fixture", ANTHROPIC_API_KEY: "fixture-not-a-secret",
      ANTHROPIC_BASE_URL: `http://host.docker.internal:${this.inference.port}`, TIMEOUT_MS: "15000",
      COPILOT_MCP_FIXTURE_VALUE: "container-env-value", ...env };
    return ["--rm", "--init", "--name", name, "--cap-drop=ALL", "--security-opt=no-new-privileges",
      "--add-host", "host.docker.internal:host-gateway",
      ...Object.entries(settings).flatMap(([key, value]) => ["-e", `${key}=${value}`]),
      ...(workspace ? ["--mount", `type=bind,source=${workspace},target=/workspace`] : []),
      ...(agents ? ["--mount", `type=bind,source=${agents},target=/app/agents,readonly`] : []),
      ...(entrypoint ? ["--entrypoint", entrypoint] : []), image];
  }
  async cli(args, options = {}) {
    const name = `${this.id}-${randomUUID()}`;
    this.names.add(name);
    try {
      const profile = Object.entries(this.definitions ?? {}).find(([key, definition]) => key === args[0] || definition.name === args[0])?.[0] || (args[0] === "plain" ? "plain" : undefined);
      const settings = { ...(profile && { agents: join(this.root, "image", "profiles", profile) }), ...options };
      return await this.execute(["run", ...this.options(name, settings), ...args], { timeout: 45_000 });
    } finally { await this.remove(name); }
  }
  async http(t, options = {}) {
    const name = `${this.id}-${randomUUID()}`;
    this.names.add(name);
    t.after(() => this.remove(name));
    const args = this.options(name, options);
    const image = args.pop();
    await this.checked(["run", "-d", ...args, "-p", "127.0.0.1::8080", "--entrypoint", "node", image,
      "/app/examples/reviewer/server.mjs"]);
    const mapping = await this.checked(["port", name, "8080/tcp"]);
    const port = mapping.split("\n")[0].split(":").at(-1);
    const url = `http://127.0.0.1:${port}`;
    for (let attempt = 0; attempt < 50; attempt++) {
      try { if ((await fetch(`${url}/health`, { signal: AbortSignal.timeout(1000) })).ok) return url; }
      catch { /* Wait for the process to listen. */ }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const logs = await this.execute(["logs", name]);
    throw new Error(`HTTP container did not become healthy:\n${logs.stderr}\n${logs.stdout}`);
  }
  async remove(name) {
    const result = await this.execute(["rm", "-f", name], { timeout: 15_000 });
    if (result.code !== 0 && !/No such container/.test(result.stderr)) throw new Error(`Container cleanup failed: ${result.stderr}`);
    this.names.delete(name);
  }
  async close() {
    const failures = [];
    for (const name of this.names) {
      try { await this.remove(name); } catch (error) { failures.push(error); }
    }
    for (const image of this.ownedImages.reverse()) {
      try {
        const result = await this.execute(["image", "rm", "-f", image], { timeout: 30_000 });
        if (result.code !== 0 && !/No such image/.test(result.stderr)) throw new Error(result.stderr);
      } catch (error) { failures.push(error); }
    }
    this.ownedImages = [];
    try { await this.inference?.close(); } catch (error) { failures.push(error); }
    try { await this.mcp?.close(); } catch (error) { failures.push(error); }
    this.inference = this.mcp = undefined;
    if (this.root) {
      try { await rm(this.root, { recursive: true, force: true }); } catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures, "Integration resource cleanup failed");
  }
}
