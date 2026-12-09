import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";

// Probe selected servers before starting the model. Never include transport errors
// (which may contain headers, environment values or URLs) in diagnostics.
export async function resolveMcp(config) {
  const servers = {};
  const nativeNames = new Set();
  for (const [name, server] of Object.entries(config.agent.mcp)) {
    const selectors = config.agent.tools.filter(t => t.startsWith(`${name}/`)).map(t => t.slice(name.length + 1));
    if (!selectors.length) continue;
    const client = new Client({ name: "run-agent", version: "1.0.0" });
    let transport;
    try {
      config.signal.throwIfAborted();
      transport = server.type === "stdio"
        ? new StdioClientTransport({ command: server.command, args: server.args ?? [], env: { ...process.env, ...config.env, ...server.env }, stderr: "ignore" })
        : server.type === "http"
          ? new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: server.headers } })
          : new SSEClientTransport(new URL(server.url), { requestInit: { headers: server.headers }, eventSourceInit: { fetch: (url, init) => fetch(url, { ...init, headers: server.headers }) } });
      const stop = () => { void client.close(); };
      config.signal.addEventListener("abort", stop, { once: true });
      try {
        await client.connect(transport, { signal: config.signal });
        const offered = [];
        let cursor;
        do {
          const page = await client.listTools({ cursor }, { signal: config.signal });
          offered.push(...page.tools.map(t => t.name));
          cursor = page.nextCursor;
        } while (cursor);
        const permitted = offered.filter(t => server.tools.includes("*") || server.tools.includes(t));
        const selected = selectors.includes("*") ? permitted : selectors;
        for (const tool of selected) {
          if (!offered.includes(tool)) throw Error();
          // Both native naming schemes must preserve the identity without
          // sanitization or collisions, otherwise the portable mapping is unsafe.
          if (!/^[A-Za-z0-9_-]+$/.test(tool) || nativeNames.has(`${name}-${tool}`)) throw Error();
          nativeNames.add(`${name}-${tool}`);
        }
        servers[name] = { ...server, tools: selected, offeredTools: offered, ...(server.type === "stdio" && { env: { ...process.env, ...config.env, ...server.env } }) };
      } finally { config.signal.removeEventListener("abort", stop); }
    } catch {
      if (config.signal.aborted) throw config.signal.reason;
      throw new Error(`MCP server ${name}: connection or selected-tool validation failed`);
    } finally { await client.close().catch(() => {}); if (transport) await transport.close().catch(() => {}); }
  }
  return servers;
}
