// Exercise the real embedded runtime without a token or a model request.
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CopilotClient } from "@microsoft/copilot-sdk";
import { readOnly } from "../run.mjs";

const directory = await mkdtemp(join(tmpdir(), "run-agent-smoke-"));
const client = new CopilotClient({ mode: "coding-agent" });
try {
  await writeFile(join(directory, "smoke.agent.md"),
    '---\nname: smoke\ndescription: Smoke test fixture\ntools: ["view"]\n---\nRead only.\n');
  const session = await client.createSession({
    model: "smoke-test",
    github: { capi: { enabled: false } },
    inference: {
      defaultProvider: "smoke",
      providers: [{ name: "smoke", type: "openai", baseUrl: "http://127.0.0.1:1/v1", apiKey: "not-a-real-key" }],
    },
    agents: { directories: [directory] },
    hooks: { enableRepositoryHooks: false, enableHostHooks: false },
    permissions: { onRequest: readOnly },
  });
  await session.rpc.agent.select({ name: "smoke" });
  const selected = await session.rpc.agent.getCurrent({});
  assert.equal(selected.agent.name, "smoke");
  console.log("Embedded runtime: discovered and selected temporary smoke agent successfully");
} finally {
  try {
    await client.stop();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
