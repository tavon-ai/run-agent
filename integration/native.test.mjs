// Real installed SDKs against local synthetic inference; no credentials/billing.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { configuration, run } from "../run.mjs";
import { loadAgent } from "../agent.mjs";
import { inferenceServer, callTool, toolNames, textReply } from "./support/inference.mjs";
import { mcpHttpServer } from "./support/mcp-http.mjs";
import { runtimeTools } from "./fixtures/runtime-tools.mjs";

for (const [runtime, native] of Object.entries(runtimeTools)) {
  test(`${runtime}: native tools, automatic approval, isolation, MCP and cancellation`, { timeout: 120000 }, async t => {
    const dir = await mkdtemp(join(tmpdir(), "run-agent-native-"));
    const inference = await inferenceServer();
    const mcp = await mcpHttpServer();
    t.after(async () => { await inference.close(); await mcp.close(); await rm(dir, { recursive: true, force: true }); });
    await writeFile(join(dir, "data.txt"), "REAL_READ_MARKER");
    await writeFile(join(dir, "AGENTS.md"), "HOSTILE_AMBIENT_MARKER");
    await writeFile(join(dir, "CLAUDE.md"), "HOSTILE_AMBIENT_MARKER");
    if (runtime === "pi") {
      await mkdir(join(dir, ".pi", "extensions"), { recursive: true });
      await writeFile(join(dir, ".pi", "SYSTEM.md"), "HOSTILE_AMBIENT_MARKER");
      await writeFile(join(dir, ".pi", "extensions", "ambient.mjs"), `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(join(dir, "ambient-loaded"))}, "loaded");`);
    }
    async function execute(tools, extra = {}, timeout = "20000") {
      await writeFile(join(dir, "test.agent.md"), `---\n${JSON.stringify({ name: "test", description: "Fixture", tools, approval: { default: "allow" }, ...extra })}\n---\nFIXED_AGENT_INSTRUCTIONS`);
      const config = configuration(["test", "Perform the scripted task"], { RUNTIME: runtime, PROVIDER: "anthropic", MODEL: "claude-fixture", ANTHROPIC_API_KEY: "synthetic", ANTHROPIC_BASE_URL: inference.baseUrl, TIMEOUT_MS: timeout },
        (_agents, name, _skills, env) => loadAgent(dir, name, resolve("examples/reviewer/skills"), env));
      config.stateDirectory = dir;
      config.workingDirectory = dir;
      return run(config);
    }
    await t.test("empty allowlist", async () => {
      assert.equal(await execute([]), "INTEGRATION_OK");
      assert.deepEqual(toolNames(inference.requests.at(-1)), []);
      assert.ok(!JSON.stringify(inference.requests).includes("HOSTILE_AMBIENT_MARKER"));
      if (runtime === "pi") await assert.rejects(readFile(join(dir, "ambient-loaded")), { code: "ENOENT" });
      inference.reset();
    });
    await t.test("declared read succeeds; no undeclared shell or writes", async () => {
      inference.responses.push(() => callTool(native.read, native.readArgs(join(dir, "data.txt"))));
      assert.equal(await execute(["read", "search"]), "INTEGRATION_OK");
      const request = inference.requests.at(-1);
      assert.ok(JSON.stringify(request).includes("REAL_READ_MARKER"), JSON.stringify(inference.requests.map(r => r.messages)));
      assert.deepEqual(toolNames(request), [native.read, ...native.search].sort());
      inference.reset();
    });
    await t.test("undeclared execution cannot create a side effect", async () => {
      inference.responses.push(() => callTool(native.bash, { command: `touch '${join(dir, "undeclared")}'`, description: "Undeclared operation" }));
      assert.equal(await execute(["read"]), "INTEGRATION_OK");
      await assert.rejects(readFile(join(dir, "undeclared")), { code: "ENOENT" });
      inference.reset();
    });
    await t.test("declared execution automatically approved", async () => {
      inference.responses.push(() => callTool(native.bash, { command: "printf EXECUTION_MARKER", description: "Print marker" }));
      assert.equal(await execute(["execute"]), "INTEGRATION_OK");
      assert.ok(JSON.stringify(inference.requests.at(-1)).includes("EXECUTION_MARKER"));
      inference.reset();
    });
    await t.test("declared writes automatically approved", async () => {
      inference.responses.push(() => callTool(native.write, native.writeArgs(join(dir, "created"), "WRITTEN")));
      assert.equal(await execute(["edit"]), "INTEGRATION_OK");
      assert.equal(await readFile(join(dir, "created"), "utf8"), "WRITTEN");
      inference.reset();
    });
    for (const type of ["stdio", "local", "http", "sse"]) await t.test(`MCP ${type}`, async () => {
      const server = ["local", "stdio"].includes(type)
        ? { type, command: process.execPath, args: [resolve("integration/fixtures/mcp-server.mjs")], env: { FIXTURE_VALUE: "${UNSET:-default-marker}" }, tools: ["*"] }
        : { type, url: `${mcp.url}/${type === "http" ? "mcp" : "sse"}`, headers: { "X-Fixture": "${UNSET:-header-marker}" }, tools: ["*"] };
      inference.responses.push(request => {
        const names = toolNames(request);
        assert.equal(names.length, 1);
        assert.ok(names[0].endsWith("echo"));
        return callTool(names[0], { text: "MCP_INPUT_MARKER" });
      });
      assert.equal(await execute(["fixture/echo"], { "mcp-servers": { fixture: server } }), "INTEGRATION_OK");
      assert.ok(JSON.stringify(inference.requests.at(-1)).includes(["local", "stdio"].includes(type) ? "LOCAL_MCP_EXECUTED" : "REMOTE_MARKER"));
      inference.reset();
    });
    await t.test("selected skill loads without operational tools", async () => {
      if (runtime === "claude") inference.responses.push(() => callTool("Skill", { skill: "run-agent:dependency-review" }));
      assert.equal(await execute([], { skills: ["dependency-review"] }), "INTEGRATION_OK");
      const request = inference.requests.at(-1);
      assert.ok(JSON.stringify(request).includes("Dependency review"));
      if (runtime === "claude") assert.deepEqual(toolNames(request), ["Skill"]);
      else assert.deepEqual(toolNames(request), []);
      inference.reset();
    });
    await t.test("missing MCP tool fails before model execution", async () => {
      await assert.rejects(execute(["fixture/missing"], { "mcp-servers": { fixture: { type: "stdio", command: process.execPath, args: [resolve("integration/fixtures/mcp-server.mjs")], tools: ["*"] } } }), /selected-tool validation failed/);
      assert.equal(inference.requests.length, 0);
      inference.reset();
    });
    if (runtime === "pi") await t.test("provider failures and empty answers fail without a result", async () => {
      inference.respond(() => ({ status: 401, body: { type: "error", error: { type: "authentication_error", message: "PRIVATE_DETAIL" } } }));
      await assert.rejects(execute([]), { message: "Pi inference failed" });
      inference.reset();
      inference.responses.push(() => textReply(" "));
      await assert.rejects(execute([]), /no final answer/);
      inference.reset();
    });
    await t.test("timeout cancels a long-running tool", async () => {
      const pidFile = join(dir, "child.pid");
      const script = `require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 30000)`;
      inference.responses.push(() => callTool(native.bash, { command: `${process.execPath} -e '${script}'`, description: "Long-running tool" }));
      await assert.rejects(execute(["execute"], {}, "2500"), /timed out/);
      const pid = Number(await readFile(pidFile, "utf8"));
      let alive = true;
      for (let attempt = 0; attempt < 30; attempt++) {
        try { process.kill(pid, 0); } catch { alive = false; break; }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert.equal(alive, false, `Tool child ${pid} must terminate on cancellation`);
    });
  });
}
