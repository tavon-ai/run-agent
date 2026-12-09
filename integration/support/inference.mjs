import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

// Anthropic wire-protocol fixture. Both the CLI and HTTP service use their real
// production provider configuration; no SDK hooks or methods are replaced.
export async function inferenceServer({ host = "127.0.0.1" } = {}) {
  const requests = [];
  const responses = [];
  const errors = [];
  let responder;
  const server = createServer(async (request, response) => {
    try {
      if (request.url.includes("/models")) {
        const id = decodeURIComponent(request.url.split("/models/")[1]?.split("?")[0] || "claude-fixture");
        const model = { id, type: "model", display_name: "Fixture", created_at: "2025-01-01T00:00:00Z" };
        response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(request.url.includes("/models/") ? model : { data: [model], has_more: false, first_id: id, last_id: id }));
        return;
      }
      if (!request.url.split("?")[0].endsWith("/messages")) {
        response.writeHead(404).end();
        return;
      }
      let body = "";
      for await (const chunk of request) body += chunk;
      const payload = JSON.parse(body);
      requests.push(payload);
      const reply = (responses.shift() ?? responder)?.(payload) ?? textReply();
      if (reply.status) {
        response.writeHead(reply.status, { "Content-Type": "application/json" }).end(JSON.stringify(reply.body));
        return;
      }
      const message = { id: `msg_${randomUUID()}`,  type: "message", role: "assistant", model: payload.model,
        content: reply, stop_reason: reply.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn",
        stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
      if (!payload.stream) {
        response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(message));
        return;
      }
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      const event = (type, data) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      event("message_start", { message: { ...message, content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } } });
      reply.forEach((block, index) => {
        const tool = block.type === "tool_use";
        event("content_block_start", { index, content_block: tool ? { ...block, input: {} } : { type: "text", text: "" } });
        event("content_block_delta", { index, delta: tool
          ? { type: "input_json_delta", partial_json: JSON.stringify(block.input) }
          : { type: "text_delta", text: block.text } });
        event("content_block_stop", { index });
      });
      event("message_delta", { delta: { stop_reason: message.stop_reason, stop_sequence: null }, usage: { output_tokens: 5 } });
      event("message_stop", {});
      response.end();
    } catch (error) {
      errors.push(error);
      response.writeHead(500).end(JSON.stringify({ error: "Fixture failure" }));
    }
  });
  await new Promise((resolve) => server.listen(0, host, resolve));
  return {
    port: server.address().port, requests, responses, errors,
    get baseUrl() { return `http://127.0.0.1:${server.address().port}`; },
    reset() { requests.length = 0; responses.length = 0; errors.length = 0; responder = undefined; },
    respond(fn) { responder = fn; },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

export const textReply = (text = "INTEGRATION_OK") => [{ type: "text", text }];
export const callTool = (name, input) => [{ type: "tool_use", id: `call_${randomUUID()}`, name, input }];
export const toolNames = (request) => (request.tools ?? []).map((tool) => tool.name).sort();
export const instructions = (request) => typeof request.system === "string" ? request.system
  : (request.system ?? []).map((block) => block.text ?? "").join("\n");
