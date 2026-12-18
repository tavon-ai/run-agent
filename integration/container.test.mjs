import test, { before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Containers } from "./support/container.mjs";
import { callTool, instructions, toolNames } from "./support/inference.mjs";
import { agentFile, aliasId } from "./fixtures/profiles.mjs";
import { runtimeTools } from "./fixtures/runtime-tools.mjs";

const containers = new Containers();
before(() => containers.start(), { timeout: 720000 });
after(() => containers.close(), { timeout: 120000 });
beforeEach(() => containers.reset());
afterEach(() => assert.deepEqual(containers.inference?.errors ?? [], []));
const scenario = (name, fn) => test(name, { timeout: 75000 }, fn);
const lastRequest = () => containers.inference.requests.at(-1);
const messages = () => JSON.stringify(lastRequest()?.messages);
async function run(agent, options) {
  const result = await containers.cli([agent, "USER_PROMPT_MARKER"], options);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout.trim(), "INTEGRATION_OK");
  return lastRequest();
}
function requestTool(name, input) {
  containers.inference.responses.push(request => {
    assert.ok(toolNames(request).includes(name), `${name} must be exposed`);
    return callTool(name, input);
  });
}
scenario("packaging: base help works and packaged definition directories are empty", async () => {
  const result = await containers.cli(["--help"], { image: containers.base });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Usage/);
  assert.equal(containers.inference.requests.length, 0);
  const check = await containers.cli(["-e", 'const fs=require("node:fs");for(const p of ["/app/agents","/app/skills"])if(fs.readdirSync(p).length)process.exit(1)'], { image: containers.base, entrypoint: "node" });
  assert.equal(check.code, 0, check.stderr);
});
// Former Copilot-native behaviors now fail explicitly, rather than disappear
// from coverage. Fixtures are in separate roots so one bad manifest does not
// prevent a valid manifest in a different package from loading.
for (const agent of ["filename", "plain", "all", "omitted", "csv", "unknown", "annotations", "delegate", "automatic", "manual", "retired", "precedence",
  ...["Read", "NotebookRead", "rEaD", "shell", "Bash", "Edit", "MultiEdit", "Write", "NotebookEdit", "Grep", "Glob", "custom-agent", "Task"].map(aliasId)]) {
  scenario(`v1 rejects former native behavior: ${agent}`, async () => {
    const result = await containers.cli([agent, "Task"]);
    assert.equal(result.code, 2, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(containers.inference.requests.length, 0);
  });
}
for (const [runtime, native] of Object.entries(runtimeTools)) {
  const settings = { env: { RUNTIME: runtime } };
  scenario(`${runtime}: name selection and Markdown instructions`, async () => {
    assert.ok(instructions(await run("Display Fixture", settings)).includes("DISPLAY_INSTRUCTIONS"));
    assert.ok(instructions(await run("markdown", settings)).includes(containers.definitions.markdown.body));
  });
  scenario(`${runtime}: explicit model and fallback`, async () => {
    assert.equal((await run("model", settings)).model, "claude-fixture");
    assert.equal((await run("reviewer", { env: { RUNTIME: runtime, MODEL: "other-model" } })).model, "other-model");
    const conflict = await containers.cli(["model", "Task"], { env: { RUNTIME: runtime, MODEL: "conflicting" } });
    assert.equal(conflict.code, 2);
  });
  scenario(`${runtime}: empty list exposes no operational tools`, async () => {
    assert.deepEqual(toolNames(await run("empty", settings)), []);
  });
  scenario(`${runtime}: read-only tool list, automatic read approval and ambient isolation`, async () => {
    const workspace = await containers.workspace();
    for (const file of ["AGENTS.md", "CLAUDE.md"]) await writeFile(join(workspace, file), "HOSTILE_CONFIGURATION_MARKER");
    requestTool(native.read, native.readArgs("/workspace/input.txt"));
    const request = await run("read", { workspace, ...settings });
    assert.ok(messages().includes("WORKSPACE_READ_RESULT"));
    assert.deepEqual(toolNames(request), [native.read]);
    assert.ok(!JSON.stringify(containers.inference.requests).includes("HOSTILE_CONFIGURATION_MARKER"));
  });
  scenario(`${runtime}: declared shell and writes are approved without PERMISSIONS`, async () => {
    const workspace = await containers.workspace();
    requestTool(native.bash, { command: "node /app/fixtures/tool.mjs", description: "Run trusted fixture" });
    await run("execute", { workspace, ...settings });
    assert.equal(await readFile(join(workspace, "tool-result.txt"), "utf8"), "SHELL_SIDE_EFFECT");
    requestTool(native.write, native.writeArgs("/workspace/created", "CREATED"));
    await run("edit", { workspace, ...settings });
    assert.equal(await readFile(join(workspace, "created"), "utf8"), "CREATED");
  });
  for (const type of ["local", "stdio", "http", "sse"]) scenario(`${runtime}: selected MCP ${type} executes automatically`, async () => {
    containers.inference.responses.push(request => {
      const names = toolNames(request).filter(n => n.includes("fixture"));
      assert.equal(names.length, 1);
      assert.ok(names[0].endsWith("echo"));
      return callTool(names[0], { text: "mcp input" });
    });
    await run(`mcp-${type}`, settings);
    assert.ok(messages().includes(["local", "stdio"].includes(type) ? "LOCAL_MCP_EXECUTED" : "REMOTE_MARKER"));
    if (["http", "sse"].includes(type)) assert.ok(containers.mcp.headers.some(h => h["x-fixture"] === "container-env-value"));
  });
  scenario(`${runtime}: server wildcard and unselected MCP server`, async () => {
    assert.equal(toolNames(await run("mcp-wildcard", settings)).filter(n => n.includes("fixture")).length, 2);
    assert.ok(!toolNames(await run("mcp-hidden", settings)).some(n => n.includes("fixture")));
  });
  scenario(`${runtime}: selected skill and bundled execution`, async () => {
    const workspace = await containers.workspace();
    await writeFile(join(workspace, "package.json"), JSON.stringify({ name: "DEPENDENCY_FIXTURE_OUTPUT", dependencies: { ranged: "^1.0.0" }, scripts: { postinstall: "touch /workspace/lifecycle-ran" } }));
    if (runtime === "claude") requestTool("Skill", { skill: "run-agent:dependency-review" });
    requestTool(native.bash, { command: "node /app/skills/dependency-review/scripts/summarize.mjs /workspace/package.json", description: "Inspect packaged manifest as data" });
    await run("dependency", { workspace, ...settings });
    assert.ok(messages().includes("DEPENDENCY_FIXTURE_OUTPUT"));
    await assert.rejects(readFile(join(workspace, "lifecycle-ran")), { code: "ENOENT" });
  });
}
for (const runtime of ["pi", "pi-durable"]) scenario(`${runtime}: search works in the base image without exposing read`, async () => {
  const workspace = await containers.workspace();
  const agents = join(workspace, "agents");
  await mkdir(agents);
  await writeFile(join(agents, "search.agent.md"), agentFile({ name: "search", tools: ["search"], body: "Search the workspace" }));
  requestTool("find", { pattern: "*.txt" });
  requestTool("grep", { pattern: "WORKSPACE_READ_RESULT" });
  const request = await run("search", { workspace, agents, env: { RUNTIME: runtime } });
  assert.deepEqual(toolNames(request), ["find", "grep"]);
  assert.ok(messages().includes("input.txt"));
  assert.ok(messages().includes("WORKSPACE_READ_RESULT"));
});
scenario("agent definitions can be mounted at the fixed path", async () => {
  const workspace = await containers.workspace();
  const agents = join(workspace, "agents");
  await mkdir(agents);
  await writeFile(join(agents, "custom.agent.md"), agentFile({ name: "custom", tools: [], body: "MOUNTED_AGENT_INSTRUCTIONS" }));
  assert.ok(instructions(await run("custom", { workspace, agents })).includes("MOUNTED_AGENT_INSTRUCTIONS"));
});
for (const env of [{ PERMISSIONS: "all" }, { PERMISSIONS: "read-only" }, { ANTHROPIC_API_KEY: "" }]) scenario(`configuration failure before inference: ${Object.keys(env)[0]}=${Object.values(env)[0]}`, async () => {
  const result = await containers.cli(["read", "Task"], { env });
  assert.equal(result.code, 2);
  assert.equal(result.stdout, "");
  assert.equal(containers.inference.requests.length, 0);
});
scenario("HTTP: real service handles health and sequential fixed-agent reviews", async t => {
  const url = await containers.http(t);
  assert.deepEqual(await (await fetch(`${url}/health`)).json(), { status: "ok" });
  for (const prompt of ["first", "second"]) {
    const response = await fetch(`${url}/run`, { method: "POST", body: JSON.stringify({ prompt, agent: "execute", permissions: "all" }) });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { answer: "INTEGRATION_OK" });
    assert.ok(instructions(lastRequest()).includes("REVIEWER_INSTRUCTIONS"));
    assert.ok(!toolNames(lastRequest()).includes("bash"));
  }
});
scenario("HTTP: invalid requests never invoke inference", async t => {
  const url = await containers.http(t);
  for (const body of ["{", "{}", "null", '{"prompt":123}', '{"prompt":" "}']) assert.equal((await fetch(`${url}/run`, { method: "POST", body })).status, 400);
  assert.equal((await fetch(`${url}/run`)).status, 405);
  assert.equal((await fetch(`${url}/missing`)).status, 404);
  assert.equal((await fetch(`${url}/run`, { method: "POST", body: "x".repeat(1024 * 1024 + 1) })).status, 413);
  assert.equal(containers.inference.requests.length, 0);
});
scenario("HTTP: provider failures are sanitized and health stays available", async t => {
  containers.inference.respond(() => ({ status: 401, body: { type: "error", error: { type: "authentication_error", message: "PRIVATE_PROVIDER_DETAIL" } } }));
  const url = await containers.http(t);
  const response = await fetch(`${url}/run`, { method: "POST", body: JSON.stringify({ prompt: "review" }) });
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "Agent request failed" });
  assert.equal((await fetch(`${url}/health`)).status, 200);
});
