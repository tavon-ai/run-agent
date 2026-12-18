import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";

// Probe selected servers before starting the model. Never include transport errors
// (which may contain headers, environment values or URLs) in diagnostics.
async function selectMcp(config, connections) {
  const servers = {};
  const nativeNames = new Set();
  for (const [name, server] of Object.entries(config.agent.mcp)) {
    const selectors = config.agent.tools.filter(t => t.startsWith(`${name}/`)).map(t => t.slice(name.length + 1));
    if (!selectors.length) continue;
    const client = new Client({ name: "run-agent", version: "1.0.0" });
    let transport;
    const stop = () => { void close(); };
    let closing;
    const close = () => closing ??= (async () => {
      config.signal.removeEventListener("abort", stop);
      await client.close().catch(() => {});
      await transport?.close().catch(() => {});
    })();
    let retained = false;
    try {
      config.signal.throwIfAborted();
      const env = server.type === "stdio" ? { ...process.env, ...config.env, ...server.env } : undefined;
      transport = server.type === "stdio"
        ? new StdioClientTransport({ command: server.command, args: server.args ?? [], env, stderr: "ignore" })
        : server.type === "http"
          ? new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: server.headers } })
          : new SSEClientTransport(new URL(server.url), { requestInit: { headers: server.headers }, eventSourceInit: { fetch: (url, init) => fetch(url, { ...init, headers: server.headers }) } });
      config.signal.addEventListener("abort", stop, { once: true });
      await client.connect(transport, { signal: config.signal });
      const offered = new Map();
      let cursor;
      do {
        const page = await client.listTools({ cursor }, { signal: config.signal });
        for (const tool of page.tools) {
          if (offered.has(tool.name)) throw Error();
          offered.set(tool.name, tool);
        }
        cursor = page.nextCursor;
      } while (cursor);
      const permitted = [...offered.keys()].filter(t => server.tools.includes("*") || server.tools.includes(t));
      const selected = selectors.includes("*") ? permitted : selectors;
      for (const tool of selected) {
        if (!offered.has(tool)) throw Error();
        // Native naming must preserve tool identity without sanitization or collisions.
        if (!/^[A-Za-z0-9_-]+$/.test(tool) || nativeNames.has(`${name}-${tool}`)) throw Error();
        nativeNames.add(`${name}-${tool}`);
      }
      if (connections && selected.length) {
        connections.push({ name, client, close, tools: selected.map(tool => offered.get(tool)) });
        retained = true;
      }
      servers[name] = { ...server, tools: selected, offeredTools: [...offered.keys()], ...(env && { env }) };
    } catch {
      if (config.signal.aborted) throw config.signal.reason;
      throw new Error(`MCP server ${name}: connection or selected-tool validation failed`);
    } finally {
      if (!retained) await close();
    }
  }
  return servers;
}

export const resolveMcp = config => selectMcp(config);

// Pi registers the selected tools directly, without installing an MCP extension
// or asking the runtime to discover servers a second time.
export async function connectMcp(config) {
  const connections = [];
  const close = () => Promise.all(connections.map(connection => connection.close()));
  try {
    await selectMcp(config, connections);
    return { connections, close };
  } catch (error) {
    await close();
    throw error;
  }
}
