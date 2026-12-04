import { createServer } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { configuration, run } from "../../run.mjs";

async function review(prompt) {
  const config = configuration(["reviewer", prompt]);
  const { CopilotClient, approveAll } = await import("@microsoft/copilot-sdk");
  // run() always stops this request's client, including on failure.
  return run(config, new CopilotClient({ mode: "coding-agent" }), approveAll);
}

export function createReviewerServer({ execute = review } = {}) {
  return createServer(async (request, response) => {
    const reply = (status, body) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (request.url === "/health" && request.method === "GET") {
      reply(200, { status: "ok" });
      return;
    }
    if (request.url !== "/run") {
      reply(404, { error: "Not found" });
      return;
    }
    if (request.method !== "POST") {
      response.setHeader("Allow", "POST");
      reply(405, { error: "Use POST /run" });
      return;
    }

    let body;
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        if (size > 1024 * 1024) {
          reply(413, { error: "Request body exceeds 1 MiB" });
          return;
        }
        chunks.push(chunk);
      }
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      reply(400, { error: "Expected a JSON body" });
      return;
    }
    if (typeof body?.prompt !== "string" || !body.prompt.trim()) {
      reply(400, { error: "prompt must be a nonempty string" });
      return;
    }
    try {
      reply(200, { answer: await execute(body.prompt) });
    } catch {
      // Do not expose provider errors or credentials to callers.
      reply(500, { error: "Agent request failed" });
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Fail before listening if the provider/model configuration is invalid.
  configuration(["reviewer", "startup"]);
  const port = Number(process.env.PORT || 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORT");
  const server = createReviewerServer();
  server.listen(port, "0.0.0.0", () => console.log(`Reviewer listening on port ${port}`));
  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.on(signal, () => server.close());
  }
}
