import { createServer } from "node:http";

// Supports both stateless Streamable HTTP and the legacy SSE transport.
export async function mcpHttpServer({ host = "127.0.0.1" } = {}) {
  const calls = [];
  const headers = [];
  const urls = [];
  const streams = new Map();
  let sequence = 0;
  const server = createServer(async (request, response) => {
    headers.push(request.headers);
    urls.push(request.url);
    if (request.method === "GET" && request.url === "/sse") {
      const id = String(++sequence);
      streams.set(id, response);
      response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      response.write(`event: endpoint\ndata: /messages?session=${id}\n\n`);
      request.on("close", () => streams.delete(id));
      return;
    }
    if (request.method === "DELETE") { response.writeHead(200).end(); return; }
    if (request.method !== "POST") { response.writeHead(405).end(); return; }
    let body = "";
    for await (const chunk of request) body += chunk;
    const message = JSON.parse(body);
    if (message.id === undefined) { response.writeHead(202).end(); return; }
    let result;
    if (message.method === "initialize") {
      result = { protocolVersion: message.params?.protocolVersion ?? "2025-03-26", capabilities: { tools: {} },
        serverInfo: { name: "integration-http", version: "1" } };
    } else if (message.method === "tools/list") {
      result = { tools: ["echo", "other"].map((name) => ({ name, description: `Fixture ${name}`, inputSchema: {
        type: "object", properties: { text: { type: "string" } }, required: ["text"],
      } })) };
    } else if (message.method === "tools/call") {
      calls.push(message.params);
      result = { content: [{ type: "text", text: `REMOTE_MARKER:${message.params.arguments.text}` }] };
    } else result = {};
    const payload = JSON.stringify({ jsonrpc: "2.0", id: message.id, result });
    if (request.url.startsWith("/messages")) {
      const id = new URL(request.url, "http://localhost").searchParams.get("session");
      streams.get(id)?.write(`event: message\ndata: ${payload}\n\n`);
      response.writeHead(202).end();
    } else {
      response.writeHead(200, { "Content-Type": "application/json" }).end(payload);
    }
  });
  await new Promise((resolve) => server.listen(0, host, resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`, port: server.address().port, calls, headers, urls,
    reset() { calls.length = 0; headers.length = 0; urls.length = 0; },
    async close() {
      for (const stream of streams.values()) stream.end();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
