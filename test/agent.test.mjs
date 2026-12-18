import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { validateAgent, substitute, loadAgent, ConfigurationError } from "../agent.mjs";
const data = { name: "reviewer", description: "Review", tools: [], approval: { default: "allow" } };
const source = value => `---\n${JSON.stringify(value)}\n---\nInstructions`;

test("strict required contract and unsupported fields", () => {
  assert.deepEqual(validateAgent(source(data)).tools, []);
  for (const field of Object.keys(data)) {
    const value = { ...data }; delete value[field];
    assert.throws(() => validateAgent(source(value)), ConfigurationError);
  }
  for (const field of ["prompt", "infer", "metadata", "target", "disable-model-invocation", "user-invocable", "argument-hint", "handoffs"]) assert.throws(() => validateAgent(source({ ...data, [field]: false })), new RegExp(field));
  for (const approval of [null, [], {}, { default: "ask" }, { default: "allow", ask: [] }, { default: "allow", unknown: true }]) assert.throws(() => validateAgent(source({ ...data, approval })), /approval/);
  for (const tools of [undefined, "read,search", ["*"], ["web"], ["agent"], ["todo"], ["view"], ["x/y"], ["read", "read"]]) assert.throws(() => validateAgent(source({ ...data, tools })), /tools/);
  for (const model of ["claude", "unknown/model", "copilot/auto", "anthropic/", "anthropic/a b"]) assert.throws(() => validateAgent(source({ ...data, model })), /model/);
  assert.throws(() => validateAgent("---\nname: a\nname: b\n---\nBody"), /YAML/);
  assert.throws(() => validateAgent(source(data).replace("Instructions", " ")), /instructions/);
});
test("runtime is optional and accepts only supported SDK runtimes", () => {
  assert.equal(validateAgent(source(data)).runtime, undefined);
  for (const runtime of ["claude", "copilot", "pi", "pi-durable"]) assert.equal(validateAgent(source({ ...data, runtime })).runtime, runtime);
  for (const runtime of [null, "", "bad", "Claude", false, [], {}]) assert.throws(() => validateAgent(source({ ...data, runtime })), /runtime must be copilot, claude, pi, or pi-durable/);
});
test("MCP validation, policy intersection, and shared substitution", () => {
  const server = { type: "stdio", command: "node", args: [], env: { KEY: "$TOKEN", DEFAULT: "${UNSET:-default}" }, tools: ["yes"] };
  const value = { ...data, tools: ["s/yes"], "mcp-servers": { s: server } };
  assert.deepEqual(validateAgent(source(value), "test", { TOKEN: "secret" }).mcp.s.env, { KEY: "secret", DEFAULT: "default" });
  assert.throws(() => validateAgent(source(value), "test", {}), /TOKEN is unset/);
  assert.throws(() => validateAgent(source({ ...value, tools: ["s/no"] }), "test", { TOKEN: "x" }), /excluded/);
  assert.equal(substitute("$A ${A} ${B:-fallback}", { A: "value" }, "env"), "value value fallback");
  assert.throws(() => substitute("${{ secrets.NAME }}", {}, "headers"), /not supported/);
  for (const bad of [{ ...server, unknown: true }, { ...server, type: "bad" }, { ...server, args: "scalar" }, { ...server, tools: ["a*"] }]) assert.throws(() => validateAgent(source({ ...value, "mcp-servers": { s: bad } }), "test", { TOKEN: "x" }));
});
test("selection uses unique names, .agent.md only, and selected skills validate", t => {
  const dir = mkdtempSync(join(tmpdir(), "agent-spec-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "artifact.agent.md"), source(data));
  writeFileSync(join(dir, "ignored.md"), "bad");
  assert.equal(loadAgent(dir, "reviewer", dir, {}).name, "reviewer");
  assert.throws(() => loadAgent(dir, "artifact", dir, {}), /not found/);
  writeFileSync(join(dir, "duplicate.agent.md"), source(data));
  assert.throws(() => loadAgent(dir, "reviewer", dir, {}), /Duplicate/);
  rmSync(join(dir, "duplicate.agent.md"));
  writeFileSync(join(dir, "artifact.agent.md"), source({ ...data, skills: ["selected"] }));
  assert.throws(() => loadAgent(dir, "reviewer", dir, {}), /skill bundle/);
  mkdirSync(join(dir, "selected"));
  writeFileSync(join(dir, "selected", "SKILL.md"), "---\nname: selected\ndescription: Valid\n---\nSkill instructions");
  assert.equal(loadAgent(dir, "reviewer", dir, {}).bundles.length, 1);
  writeFileSync(join(dir, "selected", "SKILL.md"), "---\nname: selected\ndescription: Valid\nallowed-tools: Bash\n---\nBody");
  assert.throws(() => loadAgent(dir, "reviewer", dir, {}), /allowed-tools/);
});
