import { createServer } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { configuration, run } from "../../run.mjs";

const hello = () => run(configuration(["hello", "Say hello."]));

export function createHelloServer({ token = process.env.API_TOKEN, execute = hello } = {}) {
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
    try {
      reply(200, { answer: await execute() });
    } catch {
      // Never return provider errors or credentials to callers.
      reply(500, { error: "Agent request failed" });
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  configuration(["hello", "startup"]);
  const port = Number(process.env.PORT || 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORT");
  const server = createHelloServer();
  server.listen(port, "0.0.0.0", () => console.log(`Hello-world listening on port ${port}`));
  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.on(signal, () => server.close());
  }
}
