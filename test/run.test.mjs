import test from "node:test";
import assert from "node:assert/strict";
import { configuration, readOnly, run } from "../run.mjs";

const config = () => configuration(["reviewer", "Review this code"], {});

test("defaults and overrides", () => {
  assert.equal(config().model, "auto");
  assert.equal(config().permissions, "read-only");
  assert.equal(config().timeout, 300000);
  assert.equal(config().skillsDirectory, undefined);
  assert.equal(configuration(["a", "b"], { SKILLS_DIR: "/custom/skills" }).skillsDirectory, "/custom/skills");
  const custom = configuration(["editor", "Fix it"], { MODEL: "custom", PERMISSIONS: "all", TIMEOUT_MS: "1000", AGENTS_DIR: "/custom" });
  assert.equal(custom.directory, "/custom");
  assert.equal(custom.timeout, 1000);
  assert.equal(custom.model, "custom");
  assert.equal(custom.permissions, "all");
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
  assert.equal(await run(config(), client), "Findings");
  assert.deepEqual(client.calls.map(([name]) => name), ["create", "select", "send", "stop"]);
  assert.deepEqual(client.calls[1][1], { name: "reviewer" });
  assert.equal(client.calls[0][1].permissions.onRequest, readOnly);
  assert.equal(client.calls[2][2], 300000);
});

test("passes optional skill discovery directories to the SDK", async () => {
  const client = fakeClient();
  await run({ ...config(), skillsDirectory: "/app/skills" }, client);
  assert.deepEqual(client.calls[0][1].skills, { directories: ["/app/skills"] });
});

test("all permissions is explicit opt-in", async () => {
  const approve = () => ({ kind: "approve-once" });
  const client = fakeClient();
  await run({ ...config(), permissions: "all" }, client, approve);
  assert.equal(client.calls[0][1].permissions.onRequest, approve);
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
