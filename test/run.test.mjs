import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configuration, run } from "../run.mjs";
import { ConfigurationError, loadAgent } from "../agent.mjs";
import { permissionHandler, sessionOptions, execute as copilotExecute } from "../runtimes/copilot.mjs";
import { options, execute as claudeExecute } from "../runtimes/claude.mjs";

const dir = mkdtempSync(join(tmpdir(), "run-agent-test-"));
const manifest = (extra = "") => `---\nname: test\ndescription: Tests\ntools: [read, search]\napproval: {default: allow}\n${extra}---\nInstructions`;
writeFileSync(join(dir, "different.agent.md"), manifest());
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
const env = { RUNTIME: "copilot", COPILOT_GITHUB_TOKEN: "test-token" };
const config = extra => ({ ...configuration(["test", "Task"], { ...env, ...extra },
  (_agents, name, _skills, settings) => loadAgent(dir, name, dir, settings)), stateDirectory: dir });

test("configuration uses fixed agent, skill, and state paths", () => {
  const c = configuration(["test", "Task"], env, (agents, name, skills, settings) => {
    assert.equal(agents, "/app/agents");
    assert.equal(skills, "/app/skills");
    return loadAgent(dir, name, dir, settings);
  });
  assert.equal(c.stateDirectory, "/var/lib/run-agent");
});
test("defaults and invalid execution settings", () => {
  assert.equal(config().runtime, "copilot");
  assert.equal(config().model, "auto");
  assert.equal(config().timeout, 300000);
  for (const RUNTIME of [undefined, ""]) assert.throws(() => config({ RUNTIME }), /Runtime is required/);
  for (const extra of [{ RUNTIME: "bad" }, { PROVIDER: "bad" }, { PERMISSIONS: "" }, { COPILOT_GITHUB_TOKEN: "" }, ...["0", "-1", "1.5", "Infinity", "bad"].map(TIMEOUT_MS => ({ TIMEOUT_MS }))]) assert.throws(() => config(extra), ConfigurationError);
  for (const args of [[], ["test"], ["a", " "], ["a", "b", "c"]]) assert.throws(() => configuration(args, env), /Usage/);
});
test("provider-qualified authored models are authoritative", () => {
  writeFileSync(join(dir, "different.agent.md"), manifest("model: anthropic/claude-test\n"));
  try {
    for (const RUNTIME of ["claude", "copilot", "pi", "pi-durable"]) {
      const c = config({ RUNTIME, ANTHROPIC_API_KEY: "test-key" });
      assert.equal(c.model, "claude-test");
      assert.equal(c.provider, "anthropic");
    }
    assert.throws(() => config({ ANTHROPIC_API_KEY: "key", MODEL: "other" }), /conflicts/);
    assert.throws(() => config({ ANTHROPIC_API_KEY: "key", PROVIDER: "copilot" }), /conflicts/);
    assert.equal(config({ ANTHROPIC_API_KEY: "key", MODEL: "claude-test", PROVIDER: "anthropic" }).model, "claude-test");
  } finally { writeFileSync(join(dir, "different.agent.md"), manifest()); }
});
test("authored runtime is authoritative and model remains independently optional", () => {
  try {
    for (const runtime of ["claude", "copilot", "pi", "pi-durable"]) {
      writeFileSync(join(dir, "different.agent.md"), manifest(`runtime: ${runtime}\nmodel: anthropic/claude-test\n`));
      const credentials = { RUNTIME: undefined, ANTHROPIC_API_KEY: "key" };
      assert.equal(config(credentials).runtime, runtime);
      assert.equal(config({ ...credentials, RUNTIME: runtime }).runtime, runtime);
      for (const RUNTIME of [runtime === "claude" ? "copilot" : "claude", "bad", ""]) {
        assert.throws(() => config({ ...credentials, RUNTIME }), /RUNTIME conflicts/);
      }
      assert.throws(() => config({ ...credentials, MODEL: "other" }), /MODEL or PROVIDER conflicts/);
    }
    writeFileSync(join(dir, "different.agent.md"), manifest("runtime: claude\n"));
    const c = config({ RUNTIME: undefined, MODEL: "claude-test", ANTHROPIC_API_KEY: "key" });
    assert.equal(c.runtime, "claude");
    assert.equal(c.provider, "anthropic");
    assert.equal(c.model, "claude-test");
    assert.throws(() => config({ RUNTIME: undefined, ANTHROPIC_API_KEY: "key" }), /MODEL must be an explicit/);
    writeFileSync(join(dir, "different.agent.md"), manifest("runtime: copilot\n"));
    assert.equal(config({ RUNTIME: undefined }).model, "auto");
    writeFileSync(join(dir, "different.agent.md"), manifest("runtime: claude\nmodel: copilot/gpt-test\n"));
    assert.throws(() => config({ RUNTIME: undefined }), /requires the anthropic/);
  } finally { writeFileSync(join(dir, "different.agent.md"), manifest()); }
});
test("fallback model/provider matrix and gateway validation", () => {
  for (const RUNTIME of ["claude", "pi", "pi-durable"]) {
    assert.throws(() => config({ RUNTIME, PROVIDER: "copilot" }), /requires the anthropic/);
    for (const MODEL of [undefined, "", "auto"]) assert.throws(() => config({ RUNTIME, ANTHROPIC_API_KEY: "key", MODEL }), /MODEL/);
    assert.throws(() => config({ RUNTIME, MODEL: "claude-test" }), /ANTHROPIC_API_KEY is required/);
    assert.equal(config({ RUNTIME, MODEL: "claude-test", ANTHROPIC_API_KEY: "key" }).provider, "anthropic");
  }
  for (const ANTHROPIC_BASE_URL of ["bad", "file:///x", "https://a:b@host", "https://host?key=x"]) assert.throws(() => config({ ANTHROPIC_BASE_URL }), /ANTHROPIC_BASE_URL/);
});
test("adapter permissions fail closed", async () => {
  const c = config();
  const handler = permissionHandler(c.agent, { s: { tools: ["yes"] } }, () => {});
  for (const kind of ["shell", "write", "hook", "url", "unknown"]) assert.equal(handler({ kind }).kind, "denied-interactively-by-user");
  assert.equal(handler({ kind: "read" }).kind, "approve-once");
  assert.equal(handler({ kind: "mcp", serverName: "s", toolName: "s-yes" }).kind, "approve-once");
  assert.notEqual(handler({ kind: "mcp", serverName: "s", toolName: "no" }).kind, "approve-once");
  const o = options({ ...c, state: dir, plugin: dir }, {});
  assert.deepEqual(o.tools, ["Read", "Grep", "Glob"]);
  assert.equal(o.permissionMode, "dontAsk");
  assert.equal((await o.canUseTool("Read", {})).behavior, "allow");
  assert.equal((await o.canUseTool("Bash", {})).behavior, "deny");
  assert.equal((await o.canUseTool("Skill", { skill: "x" })).behavior, "deny");
  const s = sessionOptions({ ...c, state: dir, plugin: dir }, {});
  assert.equal(s.enableConfigDiscovery, false);
  assert.deepEqual(s.tools.availableTools, ["view", "grep", "glob"]);
  assert.equal(s.agents.definitions[0].modelPolicy, "required");
  assert.deepEqual(s.hooks.handlers.onPreToolUse({ toolName: "view" }), {});
  assert.equal(s.hooks.handlers.onPreToolUse({ toolName: "bash" }).permissionDecision, "deny");
  assert.notEqual(handler({ kind: "mcp", serverName: "__proto__", toolName: "x" }).kind, "approve-once");
});
test("state is isolated and removed on success and failure; empty output fails", async () => {
  let path;
  assert.equal(await run(config(), { adapter: async c => { path = c.state; assert.ok(existsSync(path)); return "Answer"; } }), "Answer");
  assert.ok(!existsSync(path));
  for (const answer of ["", " ", undefined]) await assert.rejects(run(config(), { adapter: async () => answer }), /no final answer/);
  await assert.rejects(run(config(), { adapter: async c => { path = c.state; throw Error("failure"); } }), /failure/);
  assert.ok(!existsSync(path));
});
test("timeout cancels execution and removes state", async () => {
  let path;
  await assert.rejects(run(config({ TIMEOUT_MS: "20" }), { adapter: async c => {
    path = c.state;
    await new Promise((_, reject) => c.signal.addEventListener("abort", () => reject(c.signal.reason), { once: true }));
  } }), /timed out/);
  assert.ok(!existsSync(path));
});
test("Copilot closes its client on startup, tool-validation, send and output failures", async () => {
  for (const stage of ["create", "tools", "send", "empty", "success"]) {
    let stopped = false;
    const client = {
      async createSession() {
        if (stage === "create") throw Error("create failed");
        return {
          rpc: { tools: { async initializeAndValidate() { if (stage === "tools") throw Error("tools failed"); }, async getCurrentMetadata() { return { tools: ["view", "grep", "glob"].map(name => ({ name })) }; } } },
          on() { return () => {}; }, async abort() {},
          async sendAndWait() { if (stage === "send") throw Error("send failed"); return { data: { content: stage === "empty" ? "" : "Answer" } }; },
        };
      },
      async stop() { stopped = true; },
    };
    const execution = run(config(), { adapter: copilotExecute, client, resolveMcp: async () => ({}) });
    if (stage === "success") assert.equal(await execution, "Answer");
    else await assert.rejects(execution, stage === "empty" ? /no final answer/ : /failed/);
    assert.ok(stopped);
  }
});
test("Claude results distinguish success, failures, and incomplete streams and close", async () => {
  for (const [messages, expected] of [
    [[{ type: "result", subtype: "success", result: "Answer" }], "Answer"],
    [[{ type: "result", subtype: "error_max_turns", errors: ["limit"] }], /error_max_turns/],
    [[], /without a final result/],
    [[{ type: "system", subtype: "init", tools: ["Bash"] }], /isolation failed/],
  ]) {
    let closed = false;
    const query = () => ({ async *[Symbol.asyncIterator]() { yield* messages; }, close() { closed = true; } });
    const execution = claudeExecute({ ...config(), state: dir, plugin: dir, signal: new AbortController().signal }, { query, resolveMcp: async () => ({}) });
    if (typeof expected === "string") assert.equal(await execution, expected); else await assert.rejects(execution, expected);
    assert.ok(closed);
  }
});
