// Test-only entrypoint, mounted into /app by e2e.mjs. Observe real SDK events.
import assert from "node:assert/strict";
import { CopilotClient, approveAll } from "@microsoft/copilot-sdk";
import { configuration, run } from "./run.mjs";

const events = [];
const client = new CopilotClient({ mode: "coding-agent" });
const observedClient = {
  async createSession(options) {
    const session = await client.createSession(options);
    session.on((event) => events.push(event));
    return session;
  },
  stop: () => client.stop(),
};
const config = configuration(["reviewer",
  "Review the Node.js project in /workspace using your dependency-review skill. " +
  "You must execute its bundled script, not just read the manifest. " +
  "Report the lifecycle hook and dependency pinning findings. Do not execute project scripts.",
]);
const answer = await run(config, observedClient, approveAll);
const skill = events.find((event) => event.type === "skill.invoked" && event.data.name === "dependency-review");
assert.ok(skill, "Expected the dependency-review skill to be loaded/invoked");
const calls = events.filter((event) => event.type === "tool.execution_start" &&
  ["bash", "powershell", "local_shell"].includes(event.data.toolName) &&
  JSON.stringify(event.data.arguments).includes("/app/skills/dependency-review/scripts/summarize.mjs"));
assert.ok(calls.length, "Expected an actual shell call to the bundled summarize.mjs");
const completed = events.find((event) => event.type === "tool.execution_complete" &&
  calls.some((call) => call.data.toolCallId === event.data.toolCallId) &&
  event.data.success && JSON.stringify(event.data.result).includes(process.env.E2E_FIXTURE_NAME));
assert.ok(completed, "Expected successful script output identifying the unique fixture");
assert.match(answer, /postinstall/i, "Review must report the lifecycle hook");
assert.match(answer, /e2e-ranged/, "Review must report the unpinned dependency");
console.log("PASS: SDK events confirm skill invocation and successful bundled-script execution; review reports fixture findings.");
