import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createReviewerServer } from "../examples/reviewer/server.mjs";

async function serve(t, execute) {
  const server = createReviewerServer({ execute });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return `http://127.0.0.1:${server.address().port}`;
}

const post = (url, body) => fetch(`${url}/run`, {
  method: "POST", headers: { "Content-Type": "application/json" }, body,
});

test("health does not invoke the agent", async (t) => {
  const url = await serve(t, () => assert.fail("Agent must not run"));
  const response = await fetch(`${url}/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok" });
});

test("POST /run returns the answer and forwards only the prompt", async (t) => {
  const prompts = [];
  const url = await serve(t, async (prompt) => {
    prompts.push(prompt);
    return `Review: ${prompt}`;
  });
  for (const prompt of ["first diff", "second diff"]) {
    const response = await post(url, JSON.stringify({ prompt, agent: "not-allowed" }));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { answer: `Review: ${prompt}` });
  }
  assert.deepEqual(prompts, ["first diff", "second diff"]);
});

test("invalid requests fail without invoking the agent", async (t) => {
  const url = await serve(t, () => assert.fail("Agent must not run"));
  for (const body of ["{", "null", "{}", '{"prompt":123}', '{"prompt":"  "}']) {
    const response = await post(url, body);
    assert.equal(response.status, 400);
    assert.ok((await response.json()).error);
  }
  assert.equal((await fetch(`${url}/missing`)).status, 404);
  const wrongMethod = await fetch(`${url}/run`);
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get("allow"), "POST");
});

test("oversized prompts are rejected", async (t) => {
  const url = await serve(t, () => assert.fail("Agent must not run"));
  const response = await post(url, JSON.stringify({ prompt: "x".repeat(1024 * 1024) }));
  assert.equal(response.status, 413);
});

test("agent failures return a generic error, not provider details", async (t) => {
  const url = await serve(t, async () => { throw new Error("secret-provider-details"); });
  const response = await post(url, '{"prompt":"review"}');
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "Agent request failed" });
});
