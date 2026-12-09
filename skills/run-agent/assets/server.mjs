import { createServer } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { configuration, run } from "../run.mjs";

const agentName = process.env.AGENT_NAME;
const executeAgent = message => run(configuration([agentName, message]));

export function createAgentServer({ token = process.env.API_TOKEN, execute = executeAgent } = {}) {
  if (!token?.trim()) throw new Error("API_TOKEN is required");
  return createServer(async (request, response) => {
    const reply = (status, body) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (request.method === "GET" && request.url === "/health") {
      return reply(200, { status: "ok" });
    }
    if (request.url !== "/run") return reply(404, { error: "Not found" });
    if (request.method !== "POST") {
      response.setHeader("Allow", "POST");
      return reply(405, { error: "Use POST /run" });
    }
    if (request.headers.authorization !== `Bearer ${token}`) {
      return reply(401, { error: "Unauthorized" });
    }
    let body;
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        if (size > 64 * 1024) {
          return reply(413, { error: "Request body exceeds 64 KiB" });
        }
        chunks.push(chunk);
      }
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return reply(400, { error: "Expected a JSON body" });
    }
    if (typeof body?.message !== "string" || !body.message.trim()) {
      return reply(400, { error: "message must be a nonempty string" });
    }
    try {
      reply(200, { answer: await execute(body.message) });
    } catch {
      // Never return provider errors or credentials to callers.
      reply(500, { error: "Agent request failed" });
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!agentName?.trim()) throw new Error("AGENT_NAME is required");
  configuration([agentName, "startup"]);
  const port = Number(process.env.PORT || 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORT");
  const server = createAgentServer();
  server.listen(port, "0.0.0.0", () => console.log(`Agent service listening on port ${port}`));
  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.on(signal, () => server.close());
  }
}
