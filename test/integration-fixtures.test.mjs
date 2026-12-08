import test from "node:test";
import assert from "node:assert/strict";
import { inferenceServer, callTool } from "../integration/support/inference.mjs";
import { mcpHttpServer } from "../integration/support/mcp-http.mjs";
import { Containers } from "../integration/support/container.mjs";
import { access, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const post = (url, body) => fetch(url, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

test("inference fixture records Anthropic requests and consumes scripted tool replies exactly once", async (t) => {
  const server = await inferenceServer();
  t.after(() => server.close());
  server.responses.push(() => callTool("view", { path: "fixture.txt" }));
  const request = { model: "claude-fixture", messages: [{ role: "user", content: "Fixture prompt" }] };
  const first = await (await post(`${server.baseUrl}/v1/messages`, request)).json();
  assert.equal(first.stop_reason, "tool_use");
  assert.deepEqual(first.content[0].input, { path: "fixture.txt" });
  const second = await (await post(`${server.baseUrl}/v1/messages`, request)).json();
  assert.equal(second.content[0].text, "INTEGRATION_OK");
  assert.deepEqual(server.requests, [request, request]);
  server.reset();
  assert.deepEqual(server.requests, []);
});

test("streaming inference fixture emits Anthropic tool deltas and a completion event", async (t) => {
  const server = await inferenceServer();
  t.after(() => server.close());
  server.responses.push(() => callTool("view", { path: "fixture.txt" }));
  const response = await post(`${server.baseUrl}/v1/messages`, { model: "claude-fixture", messages: [], stream: true });
  assert.match(response.headers.get("content-type"), /text\/event-stream/);
  const events = (await response.text()).trim().split("\n\n").map((event) => JSON.parse(event.split("\ndata: ")[1]));
  assert.equal(events[0].type, "message_start");
  assert.equal(events.at(-1).type, "message_stop");
  assert.equal(events[1].content_block.name, "view");
  assert.deepEqual(JSON.parse(events[2].delta.partial_json), { path: "fixture.txt" });
  assert.equal(events.at(-2).delta.stop_reason, "tool_use");
});

test("inference fixture can persist provider errors and reports broken scripts rather than hiding them", async (t) => {
  const server = await inferenceServer();
  t.after(() => server.close());
  server.respond(() => ({ status: 401, body: { error: "private fixture detail" } }));
  for (let i = 0; i < 2; i++) assert.equal((await post(`${server.baseUrl}/v1/messages`, {})).status, 401);
  server.reset();
  server.responses.push(() => { throw new Error("broken fixture"); });
  assert.equal((await post(`${server.baseUrl}/v1/messages`, {})).status, 500);
  assert.equal(server.errors[0].message, "broken fixture");
});

test("HTTP MCP fixture negotiates the requested protocol and records actual URL and headers", async (t) => {
  const server = await mcpHttpServer();
  t.after(() => server.close());
  const response = await fetch(`${server.url}/substituted-path`, {
    method: "POST", headers: { "Content-Type": "application/json", "X-Fixture": "dummy" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } }),
  });
  const message = await response.json();
  assert.equal(message.id, 1);
  assert.equal(message.result.protocolVersion, "2025-03-26");
  assert.deepEqual(server.urls, ["/substituted-path"]);
  assert.equal(server.headers[0]["x-fixture"], "dummy");
});

test("failed container setup closes fixture servers and removes only owned images and temporary files", async () => {
  const commands = [];
  const containers = new Containers({ execute: async (args) => {
    commands.push(args);
    return { code: args[0] === "build" ? 1 : 0, stdout: "", stderr: "fixture build failed" };
  } });
  await assert.rejects(containers.start(), /Docker build failed/);
  assert.ok(commands.some((args) => args[0] === "image" && args[1] === "rm"));
  assert.ok(!commands.some((args) => args.includes("prune")));
  assert.equal(containers.inference, undefined);
  assert.equal(containers.mcp, undefined);
  await assert.rejects(access(containers.root), { code: "ENOENT" });
});

test("CLI deadline failures still remove their named container", async () => {
  const commands = [];
  const containers = new Containers({ execute: async (args) => {
    commands.push(args);
    if (args[0] === "run") throw new Error("fixture deadline");
    return { code: 0, stdout: "", stderr: "" };
  } });
  containers.inference = { port: 43210 };
  containers.image = "candidate:test";
  await assert.rejects(containers.cli(["read", "prompt"]), /fixture deadline/);
  assert.equal(commands.at(-1)[0], "rm");
  assert.equal(commands.at(-1)[2], commands[0][commands[0].indexOf("--name") + 1]);
  assert.equal(containers.names.size, 0);
});

test("cleanup continues after Docker errors, preserves caller images and reports failures", async () => {
  const commands = [], closed = [];
  const containers = new Containers({ execute: async (args) => {
    commands.push(args);
    return { code: args[0] === "rm" ? 1 : 0, stdout: "", stderr: "fixture cleanup failure" };
  } });
  containers.root = await mkdtemp(join(tmpdir(), "runner-cleanup-unit-"));
  containers.base = "caller-owned:test";
  containers.ownedImages = ["suite-owned:test"];
  containers.names.add("suite-container");
  containers.inference = { close: async () => closed.push("inference") };
  containers.mcp = { close: async () => closed.push("mcp") };
  try {
    await assert.rejects(containers.close(), AggregateError);
    assert.deepEqual(closed, ["inference", "mcp"]);
    assert.ok(commands.some((args) => args.includes("suite-owned:test")));
    assert.ok(!commands.some((args) => args.includes("caller-owned:test")));
    await assert.rejects(access(containers.root), { code: "ENOENT" });
  } finally { await rm(containers.root, { recursive: true, force: true }); }
});

test("container arguments explicitly configure our production provider, mounts and entrypoint", () => {
  const containers = new Containers();
  containers.inference = { port: 43210 };
  containers.image = "replacement-runtime:test";
  const args = containers.options("fixture-container", { workspace: "/tmp/workspace", env: { MODEL: "other" } });
  assert.ok(args.includes("ANTHROPIC_BASE_URL=http://host.docker.internal:43210"));
  assert.ok(args.includes("MODEL=other"));
  assert.ok(args.includes("ANTHROPIC_API_KEY=fixture-not-a-secret"));
  assert.ok(args.includes("type=bind,source=/tmp/workspace,target=/workspace"));
  assert.equal(args.at(-1), "replacement-runtime:test");
  assert.ok(!args.includes("--entrypoint"), "CLI scenarios must use the image's real ENTRYPOINT");
});
