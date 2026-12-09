import { createInterface } from "node:readline";

// Runs as a real stdio MCP child inside the application container.
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (request.id === undefined) continue;
  let result;
  switch (request.method) {
    case "initialize":
      result = { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} },
        serverInfo: { name: "integration-local", version: "1" } };
      break;
    case "tools/list":
      result = { tools: ["echo", "other"].map((name) => ({ name,
        description: `Fixture ${name}`, inputSchema: { type: "object",
          properties: { text: { type: "string" } }, required: ["text"] } })) };
      break;
    case "tools/call":
      result = { content: [{ type: "text", text: JSON.stringify({
        marker: "LOCAL_MCP_EXECUTED", value: process.env.FIXTURE_VALUE,
        args: process.argv.slice(2), input: request.params.arguments,
      }) }] };
      break;
    case "ping": result = {}; break;
    default:
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id,
        error: { code: -32601, message: "Method not found" } }) + "\n");
      continue;
  }
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
}
