import test from "node:test";
import assert from "node:assert/strict";
import { configuration, readOnly, run } from "../run.mjs";
import { approveAll } from "@microsoft/copilot-sdk";

const config = () => configuration(["reviewer", "Review this code"], {});

test("defaults and overrides", () => {
  assert.equal(config().session.model, "auto");
  assert.equal(config().session.permissions.onRequest, readOnly);
  assert.equal(config().timeout, 300000);
  assert.equal(config().session.skills, undefined);
  assert.deepEqual(configuration(["a", "b"], { SKILLS_DIR: "/custom/skills" }).session.skills,
    { directories: ["/custom/skills"] });
  const custom = configuration(["editor", "Fix it"], { MODEL: "custom", PERMISSIONS: "all", TIMEOUT_MS: "1000", AGENTS_DIR: "/custom" });
  assert.deepEqual(custom.session.agents, { directories: ["/custom"] });
  assert.equal(custom.timeout, 1000);
  assert.equal(custom.session.model, "custom");
  assert.equal(custom.session.permissions.onRequest, approveAll);
});

test("Anthropic requires a key and explicit model; provider choice is explicit", () => {
  const args = ["reviewer", "Review"];
  assert.throws(() => configuration(args, { PROVIDER: "other" }), /PROVIDER/);
  assert.throws(() => configuration(args, { PROVIDER: "anthropic" }), /ANTHROPIC_API_KEY/);
  for (const model of [undefined, "", " ", "auto"]) {
    assert.throws(() => configuration(args, {
      PROVIDER: "anthropic", ANTHROPIC_API_KEY: "test-key", MODEL: model,
    }), /MODEL/);
  }
  assert.equal(configuration(args, { ANTHROPIC_API_KEY: "test-key" }).session.inference, undefined);
});

test("invalid invocation fails early", () => {
  for (const args of [[], ["reviewer"], ["", "prompt"], ["a", " "], ["a", "b", "c"]]) {
    assert.throws(() => configuration(args, {}), /Usage:/);
  }
  for (const timeout of ["0", "-1", "abc", "1.5", "Infinity"]) {
    assert.throws(() => configuration(["a", "b"], { TIMEOUT_MS: timeout }), /TIMEOUT_MS/);
  }
  assert.throws(() => configuration(["a", "b"], { PERMISSIONS: "yes" }), /PERMISSIONS/);
});

test("Anthropic endpoints default to public API and support validated proxy URLs", () => {
  const env = { PROVIDER: "anthropic", ANTHROPIC_API_KEY: "test-key", MODEL: "claude-test" };
  const endpoint = (extra = {}) => configuration(["reviewer", "Review"], { ...env, ...extra }).session.inference.providers[0].baseUrl;
  assert.equal(endpoint(), "https://api.anthropic.com");
  assert.equal(endpoint({ ANTHROPIC_BASE_URL: "http://127.0.0.1:8080/" }), "http://127.0.0.1:8080");
  assert.equal(endpoint({ ANTHROPIC_BASE_URL: "https://proxy.example/anthropic/" }), "https://proxy.example/anthropic");
  for (const url of ["bad", "file:///tmp/api", "ftp://example.com", "https://user:pass@example.com", "https://example.com?token=x", "https://example.com/#fragment"]) {
    assert.throws(() => endpoint({ ANTHROPIC_BASE_URL: url }), /ANTHROPIC_BASE_URL/);
  }
});

test("read-only fails closed for non-read and unknown permissions", () => {
  assert.equal(readOnly({ kind: "read" }).kind, "approve-once");
  for (const kind of ["write", "shell", "mcp", "url", "hook", "unknown"]) {
    assert.equal(readOnly({ kind }).kind, "denied-interactively-by-user");
  }
});

function fakeClient(failAt, content = "Findings") {
  const calls = [];
  return {
    calls,
    async createSession(options) {
      calls.push(["create", options]);
      if (failAt === "create") throw new Error("create failed");
      return {
        rpc: { agent: { async select(value) {
          calls.push(["select", value]);
          if (failAt === "select") throw new Error("select failed");
        } } },
        async sendAndWait(value, timeout) {
          calls.push(["send", value, timeout]);
          if (failAt === "send") throw new Error("send failed");
          return { data: { content } };
        },
      };
    },
    async stop() { calls.push(["stop"]); },
  };
}

test("selects directory-discovered agent before sending prompt", async () => {
  const client = fakeClient();
  const options = config();
  assert.equal(await run(options, client), "Findings");
  assert.equal(client.calls[0][1], options.session, "Pass SDK options through without remapping");
  assert.deepEqual(client.calls.map(([name]) => name), ["create", "select", "send", "stop"]);
  assert.deepEqual(client.calls[1][1], { name: "reviewer" });
  assert.equal(client.calls[0][1].permissions.onRequest, readOnly);
  assert.equal(client.calls[2][2], 300000);
});

test("Anthropic config registers the provider and model with Copilot inference disabled", async () => {
  const client = fakeClient();
  const options = configuration(["reviewer", "Review"], {
    PROVIDER: "anthropic", ANTHROPIC_API_KEY: "test-key", MODEL: "claude-test-model",
  });
  await run(options, client);
  const session = client.calls[0][1];
  assert.equal(session.model, "anthropic/claude-test-model");
  assert.deepEqual(session.github, { capi: { enabled: false } });
  assert.deepEqual(session.inference, {
    defaultProvider: "anthropic",
    providers: [{ name: "anthropic", type: "anthropic", baseUrl: "https://api.anthropic.com", apiKey: "test-key" }],
    models: [{ id: "claude-test-model", provider: "anthropic" }],
  });
  const copilot = fakeClient();
  await run(config(), copilot);
  assert.equal(copilot.calls[0][1].inference, undefined);
});

test("passes optional skill discovery directories to the SDK", async () => {
  const client = fakeClient();
  await run(configuration(["reviewer", "Review"], { SKILLS_DIR: "/app/skills" }), client);
  assert.deepEqual(client.calls[0][1].skills, { directories: ["/app/skills"] });
});

test("all permissions is explicit opt-in", async () => {
  const client = fakeClient();
  await run(configuration(["reviewer", "Review"], { PERMISSIONS: "all" }), client);
  assert.equal(client.calls[0][1].permissions.onRequest, approveAll);
});

for (const stage of ["create", "select", "send"]) {
  test(`stops client after ${stage} failure`, async () => {
    const client = fakeClient(stage);
    await assert.rejects(run(config(), client), /failed/);
    assert.equal(client.calls.at(-1)[0], "stop");
  });
}

test("empty responses fail instead of printing undefined", async () => {
  const client = fakeClient(null, "");
  await assert.rejects(run(config(), client), /no response/);
  assert.equal(client.calls.at(-1)[0], "stop");
});
