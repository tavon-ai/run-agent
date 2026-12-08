import test, { before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Containers } from "./support/container.mjs";
import { callTool, instructions, toolNames } from "./support/inference.mjs";
import { agentFile, aliasId } from "./fixtures/profiles.mjs";

const containers = new Containers();
before(() => containers.start(), { timeout: 720_000 });
after(() => containers.close(), { timeout: 120_000 });
beforeEach(() => containers.reset());
afterEach(() => assert.deepEqual(containers.inference?.errors ?? [], [], "Local fixture failure"));
const scenario = (name, fn) => test(name, { timeout: 75_000 }, fn);
const lastRequest = () => containers.inference.requests.at(-1);
const messages = () => JSON.stringify(lastRequest().messages);
async function run(agent, options) {
  const result = await containers.cli([agent, "USER_PROMPT_MARKER"], options);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout.trim(), "INTEGRATION_OK");
  assert.ok(containers.inference.requests.length > 0, "Production entrypoint must call the fixture provider");
  return lastRequest();
}
function requestTool(name, input) {
  containers.inference.responses.push((request) => {
    assert.ok(toolNames(request).includes(name), `${name} must be exposed to inference`);
    return callTool(name, input);
  });
}

scenario("packaging: base image has no agent definitions or skills and help makes no inference call", async () => {
  const result = await containers.cli(["--help"], { image: containers.base });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Usage: run-agent/);
  assert.equal(containers.inference.requests.length, 0);
  assert.equal((await containers.cli([], { image: containers.base })).code, 0, "Default image CMD should show help");
  // Image contents are a packaging contract, not SDK introspection.
  const check = await containers.cli(["-e",
    'const fs=require("node:fs");for(const p of ["/app/agents","/app/skills"])if(fs.readdirSync(p).length)process.exit(1)'],
    { image: containers.base, entrypoint: "node" });
  assert.equal(check.code, 0, check.stderr);
});
for (const [agent, marker] of [["filename", "FILENAME_INSTRUCTIONS"], ["Display Fixture", "DISPLAY_INSTRUCTIONS"], ["plain", "PLAIN_MD_INSTRUCTIONS"]]) {
  scenario(`discovery: packaged ${agent} reaches the CLI by its public name`, async () => {
    const request = await run(agent);
    assert.ok(instructions(request).includes(marker));
    assert.ok(JSON.stringify(request.messages).includes("USER_PROMPT_MARKER"));
  });
}
scenario("prompt: packaged Markdown instructions reach inference intact", async () => {
  assert.ok(instructions(await run("markdown")).includes(containers.definitions.markdown.body));
});
scenario("configuration: MODEL and provider endpoint reach the production CLI", async () => {
  assert.equal((await run("filename", { env: { MODEL: "claude-override" } })).model, "claude-override");
});
scenario("configuration: an explicit profile model matching the configured provider works", async () => {
  assert.equal((await run("model")).model, "claude-fixture");
});
scenario("configuration: AGENTS_DIR selects a mounted agent root instead of baked agents", async () => {
  const workspace = await containers.workspace();
  await mkdir(join(workspace, "alternate"));
  await writeFile(join(workspace, "alternate/custom.agent.md"), agentFile({ tools: [], body: "ALTERNATE_ROOT_INSTRUCTIONS" }));
  const request = await run("custom", { workspace, env: { AGENTS_DIR: "/workspace/alternate" } });
  assert.ok(instructions(request).includes("ALTERNATE_ROOT_INSTRUCTIONS"));
});
scenario("annotations: metadata and IDE-only fields do not become instructions", async () => {
  const system = instructions(await run("annotations"));
  for (const marker of ["ANNOTATION_NOT_INSTRUCTIONS", "HINT_NOT_INSTRUCTIONS", "HANDOFF_NOT_INSTRUCTIONS"]) assert.ok(!system.includes(marker));
});
scenario("tools: omitted and wildcard lists expose the same workspace capabilities", async () => {
  const omitted = toolNames(await run("omitted"));
  const wildcard = toolNames(await run("all"));
  assert.deepEqual(omitted, wildcard);
  assert.ok(wildcard.includes("view"));
  assert.ok(wildcard.includes("bash"));
});
scenario("tools: comma-separated authored YAML matches the array form", async () => {
  assert.deepEqual(toolNames(await run("csv")), toolNames(await run("list")));
});
for (const agent of ["empty", "unknown"]) {
  scenario(`tools: ${agent} profile exposes no workspace, execution or MCP capability`, async () => {
    const names = toolNames(await run(agent, { env: { PERMISSIONS: "all" } }));
    for (const name of ["view", "bash", "powershell", "create", "edit", "grep", "glob"]) assert.ok(!names.includes(name));
    assert.ok(!names.some((name) => name.includes("fixture")));
  });
}
for (const [alias, capability] of [
  ["Read", "view"], ["NotebookRead", "view"], ["rEaD", "view"],
  ["shell", "bash"], ["Bash", "bash"], ["Edit", "create"], ["MultiEdit", "create"],
  ["Write", "create"], ["NotebookEdit", "create"], ["Grep", "grep"], ["Glob", "glob"],
  ["custom-agent", "task"], ["Task", "task"],
]) {
  scenario(`tools: packaged ${alias} alias exposes ${capability}`, async () => {
    assert.ok(toolNames(await run(aliasId(alias))).includes(capability));
  });
}
scenario("tools: explicit read allowlist still excludes shell and writes with all permissions", async () => {
  const names = toolNames(await run("read", { env: { PERMISSIONS: "all" } }));
  assert.ok(names.includes("view"));
  for (const name of ["bash", "powershell", "create", "edit", "task"]) assert.ok(!names.includes(name));
});
scenario("permissions: default read-only policy permits a real workspace read", async () => {
  const workspace = await containers.workspace();
  requestTool("view", { path: "/workspace/input.txt" });
  await run("read", { workspace });
  assert.ok(messages().includes("WORKSPACE_READ_RESULT"));
});
for (const allowed of [false, true]) {
  scenario(`permissions: shell ${allowed ? "executes only with explicit all opt-in" : "is denied by default"}`, async () => {
    const workspace = await containers.workspace();
    requestTool("bash", { command: "node /app/fixtures/tool.mjs", description: "Run the packaged fixture" });
    await run("execute", { workspace, ...(allowed && { env: { PERMISSIONS: "all" } }) });
    assert.equal(messages().includes("LOCAL_SHELL_EXECUTED"), allowed);
    if (allowed) assert.equal(await readFile(join(workspace, "tool-result.txt"), "utf8"), "SHELL_SIDE_EFFECT");
    else await assert.rejects(readFile(join(workspace, "tool-result.txt")), { code: "ENOENT" });
  });
  scenario(`permissions: file creation ${allowed ? "works with all permissions" : "is denied by default"}`, async () => {
    const workspace = await containers.workspace();
    requestTool("create", { path: "/workspace/created.txt", file_text: "CREATED_BY_AGENT" });
    await run("edit", { workspace, ...(allowed && { env: { PERMISSIONS: "all" } }) });
    if (allowed) assert.equal(await readFile(join(workspace, "created.txt"), "utf8"), "CREATED_BY_AGENT");
    else await assert.rejects(readFile(join(workspace, "created.txt")), { code: "ENOENT" });
  });
}
scenario("invocation: packaged eligibility flags filter model-visible delegation choices", async () => {
  const request = await run("delegate");
  const task = request.tools.find((tool) => tool.name === "task");
  assert.ok(task);
  const eligible = task.input_schema.properties.agent_type.enum;
  assert.ok(eligible.includes("automatic"), "Programmatic-only child is available to model delegation");
  assert.ok(eligible.includes("precedence"), "Explicit disable-model-invocation takes precedence over retired infer");
  assert.ok(!eligible.includes("manual"));
  assert.ok(!eligible.includes("retired"));
});
scenario("invocation: programmatic-only profile is callable through our CLI", async () => { await run("automatic"); });
scenario("skills: baked skill directory is discovered and the skill body can be loaded", async () => {
  requestTool("skill", { skill: "fixture-skill" });
  await run("skill");
  assert.ok(messages().includes("SKILL_BODY_LOADED"));
});
scenario("skills: production CLI executes the packaged dependency script without project lifecycle scripts", async () => {
  const workspace = await containers.workspace();
  await writeFile(join(workspace, "package.json"), JSON.stringify({
    name: "DEPENDENCY_FIXTURE_OUTPUT", scripts: { postinstall: "touch /workspace/lifecycle-ran" },
    dependencies: { "ranged-fixture": "^1.0.0", "pinned-fixture": "1.0.0" },
  }));
  requestTool("skill", { skill: "dependency-review" });
  requestTool("bash", { command: "node /app/skills/dependency-review/scripts/summarize.mjs /workspace/package.json",
    description: "Inspect the fixture manifest" });
  await run("dependency", { workspace, env: { PERMISSIONS: "all" } });
  assert.ok(messages().includes("DEPENDENCY_FIXTURE_OUTPUT"), "Actual script output must identify the mounted manifest");
  assert.ok(messages().includes("ranged-fixture"));
  await assert.rejects(readFile(join(workspace, "lifecycle-ran")), { code: "ENOENT" });
});
for (const type of ["local", "stdio", "http", "sse"]) {
  scenario(`MCP: packaged ${type} configuration executes through the production runner`, async () => {
    containers.inference.responses.push((request) => {
      const names = toolNames(request).filter((name) => name.includes("fixture"));
      assert.equal(names.length, 1, "Agent-level MCP allowlist must select only echo");
      assert.ok(names[0].endsWith("echo"));
      return callTool(names[0], { text: "mcp input" });
    });
    await run(`mcp-${type}`, { env: { PERMISSIONS: "all" } });
    if (["local", "stdio"].includes(type)) {
      assert.ok(messages().includes("LOCAL_MCP_EXECUTED"));
      assert.ok(messages().includes("container-env-value"));
      assert.ok(messages().includes("fixture-argument"));
    } else {
      assert.ok(messages().includes("REMOTE_MARKER:mcp input"));
      assert.equal(containers.mcp.calls.length, 1);
      assert.deepEqual(containers.mcp.calls[0].arguments, { text: "mcp input" });
      assert.ok(containers.mcp.headers.some((h) => h["x-fixture"] === "container-env-value"));
    }
  });
}
scenario("MCP: server wildcard exposes all fixture tools", async () => {
  const names = toolNames(await run("mcp-wildcard")).filter((name) => name.includes("fixture"));
  assert.equal(names.length, 2);
});
scenario("MCP: a built-in-only allowlist hides configured MCP tools", async () => {
  assert.ok(!toolNames(await run("mcp-hidden")).some((name) => name.includes("fixture")));
});
scenario("MCP: default read-only permissions prevent an exposed remote tool from executing", async () => {
  containers.inference.responses.push((request) => {
    const name = toolNames(request).find((n) => n.includes("fixture") && n.endsWith("echo"));
    assert.ok(name, "MCP tool must be exposed before testing permission denial");
    return callTool(name, { text: "denied call" });
  });
  await run("mcp-http");
  assert.equal(containers.mcp.calls.length, 0);
  assert.ok(!messages().includes("REMOTE_MARKER:"));
});
for (const args of [["filename"], ["missing-agent", "prompt"]]) {
  scenario(`CLI errors: ${JSON.stringify(args)} exits nonzero without inference`, async () => {
    const result = await containers.cli(args);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /run-agent:/);
    assert.equal(result.stdout.trim(), "");
    assert.equal(containers.inference.requests.length, 0);
  });
}
scenario("CLI errors: invalid provider configuration fails before inference", async () => {
  const result = await containers.cli(["read", "prompt"], { env: { ANTHROPIC_API_KEY: "" } });
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /ANTHROPIC_API_KEY/);
  assert.equal(containers.inference.requests.length, 0);
});
scenario("HTTP: real packaged service handles health and sequential reviews", async (t) => {
  const url = await containers.http(t);
  assert.deepEqual(await (await fetch(`${url}/health`)).json(), { status: "ok" });
  assert.equal(containers.inference.requests.length, 0);
  for (const prompt of ["first HTTP prompt", "second HTTP prompt"]) {
    const response = await fetch(`${url}/run`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt, agent: "execute", permissions: "all" }), signal: AbortSignal.timeout(30_000) });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { answer: "INTEGRATION_OK" });
    assert.ok(instructions(lastRequest()).includes("REVIEWER_INSTRUCTIONS"));
    assert.ok(messages().includes(prompt));
    assert.ok(!toolNames(lastRequest()).includes("bash"), "Request JSON must not override configured agent");
  }
});
scenario("HTTP: invalid and oversized requests never invoke inference", async (t) => {
  const url = await containers.http(t);
  for (const body of ["{", "{}", "null", '{"prompt":123}', '{"prompt":" "}']) {
    assert.equal((await fetch(`${url}/run`, { method: "POST", body })).status, 400);
  }
  assert.equal((await fetch(`${url}/run`)).status, 405);
  assert.equal((await fetch(`${url}/missing`)).status, 404);
  assert.equal((await fetch(`${url}/run`, { method: "POST", body: "x".repeat(1024 * 1024 + 1) })).status, 413);
  assert.equal(containers.inference.requests.length, 0);
});
scenario("HTTP: provider failures return a generic error and health remains available", async (t) => {
  containers.inference.respond(() => ({ status: 401,
    body: { type: "error", error: { type: "authentication_error", message: "PRIVATE_PROVIDER_DETAIL" } } }));
  const url = await containers.http(t);
  const response = await fetch(`${url}/run`, { method: "POST", body: JSON.stringify({ prompt: "review" }), signal: AbortSignal.timeout(30_000) });
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "Agent request failed" });
  assert.ok(containers.inference.requests.length > 0);
  assert.equal((await fetch(`${url}/health`)).status, 200);
});
