// Exercise the real embedded runtime without a token or a model request.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { CopilotClient } from "@microsoft/copilot-sdk";
import { readOnly } from "../run.mjs";

const client = new CopilotClient({ mode: "coding-agent" });
try {
  const session = await client.createSession({
    model: "smoke-test",
    github: { capi: { enabled: false } },
    inference: {
      defaultProvider: "smoke",
      providers: [{ name: "smoke", type: "openai", baseUrl: "http://127.0.0.1:1/v1", apiKey: "not-a-real-key" }],
    },
    agents: { directories: [resolve(process.env.AGENTS_DIR || fileURLToPath(new URL("../examples/reviewer", import.meta.url)))] },
    skills: { directories: [resolve(process.env.SKILLS_DIR || fileURLToPath(new URL("../examples/reviewer/skills", import.meta.url)))] },
    hooks: { enableRepositoryHooks: false, enableHostHooks: false },
    permissions: { onRequest: readOnly },
  });
  await session.rpc.agent.select({ name: "reviewer" });
  const selected = await session.rpc.agent.getCurrent({});
  assert.equal(selected.agent.name, "reviewer");
  console.log("Embedded runtime: discovered and selected reviewer successfully");
} finally {
  await client.stop();
}
