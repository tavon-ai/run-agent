import { CopilotClient } from "@microsoft/copilot-sdk";
import { join } from "node:path";
import { resolveMcp } from "./mcp.mjs";

// Translate portable capabilities into Copilot tool names.
export const toolMap = {
  read: ["view"],
  search: ["grep", "glob"],
  edit: ["edit", "create"],
  execute: ["bash", "read_bash", "write_bash", "stop_bash", "list_bash"],
};

export function permissionHandler(agent, servers, diagnostic = message => console.error(message)) {
  return request => {
    const allowed = (request.kind === "read" && (agent.tools.includes("read") || agent.tools.includes("search")))
      || (request.kind === "write" && agent.tools.includes("edit"))
      || (request.kind === "shell" && agent.tools.includes("execute"))
      || (request.kind === "mcp" && Object.hasOwn(servers, request.serverName) && servers[request.serverName].tools.some(tool => request.toolName === `${request.serverName}-${tool}`));
    if (!allowed) diagnostic("run-agent: denied undeclared Copilot permission request");
    return { kind: allowed ? "approve-once" : "denied-interactively-by-user" };
  };
}

export function sessionOptions(config, servers) {
  const { agent } = config;
  const tools = [
    ...agent.tools.flatMap(t => toolMap[t] ?? []),
    ...Object.entries(servers).flatMap(([name, s]) => s.tools.map(t => `${name}/${t}`)),
  ];
  const nativeTools = new Set([
    ...agent.tools.flatMap(t => toolMap[t] ?? []),
    ...Object.entries(servers).flatMap(([name, s]) => s.tools.map(t => `${name}-${t}`)),
  ]);
  const model = config.provider === "anthropic" ? `anthropic/${config.model}` : config.model;
  return {
    model,
    workingDirectory: config.workingDirectory,
    enableConfigDiscovery: false,
    systemMessage: { mode: "append" },
    instructions: { skipCustomInstructions: true, onDemandDiscovery: false },
    tools: { availableTools: tools },
    agents: {
      includedBuiltinAgents: [],
      selected: agent.name,
      definitions: [{
        name: agent.name,
        description: agent.description,
        prompt: agent.body,
        tools,
        skills: agent.skills,
        model,
        modelPolicy: "required",
      }],
    },
    skills: {
      enabled: agent.skills.length > 0,
      includedBuiltinSkills: [],
      directories: agent.skills.length ? [join(config.plugin, "skills")] : [],
    },
    mcp: {
      servers: Object.fromEntries(Object.entries(servers).map(
        ([name, { offeredTools: _offered, ...server }]) => [name, server],
      )),
      enableApps: false,
    },
    hooks: {
      enableRepositoryHooks: false,
      enableHostHooks: false,
      handlers: {
        // Enforce native tool names independently of permission categories.
        onPreToolUse: input => {
          if (nativeTools.has(input.toolName)) return {};
          console.error("run-agent: denied undeclared Copilot tool invocation");
          return {
            permissionDecision: "deny",
            permissionDecisionReason: "Tool is not declared by this agent",
          };
        },
      },
    },
    permissions: { onRequest: permissionHandler(agent, servers) },
    ...(config.provider === "anthropic" ? {
      github: { capi: { enabled: false } },
      inference: {
        defaultProvider: "anthropic",
        providers: [{
          name: "anthropic",
          type: "anthropic",
          baseUrl: config.baseUrl,
          apiKey: config.env.ANTHROPIC_API_KEY,
        }],
        models: [{ id: config.model, provider: "anthropic" }],
      },
    } : { github: { token: config.env.COPILOT_GITHUB_TOKEN, capi: { enabled: true } } }),
  };
}

export async function execute(config, dependencies = {}) {
  const servers = await (dependencies.resolveMcp || resolveMcp)(config);
  config.signal.throwIfAborted();
  const client = dependencies.client || new CopilotClient({
    mode: "empty",
    baseDirectory: join(config.state, "copilot"),
  });
  let session;
  let cancellation;
  // Race SDK work against the runner's shared cancellation signal.
  const cancelled = new Promise((_, reject) => {
    cancellation = reject;
  });
  const abort = () => {
    cancellation(config.signal.reason);
    void session?.abort().catch(() => {});
  };
  config.signal.addEventListener("abort", abort, { once: true });
  try {
    const work = (async () => {
      session = await client.createSession(sessionOptions(config, servers));
      config.signal.throwIfAborted();
      await session.rpc.tools.initializeAndValidate();
      const metadata = await session.rpc.tools.getCurrentMetadata();
      const exposed = new Set(metadata.tools.map(t => t.name));
      // Verify the runtime exposed exactly the declared operational tools.
      const expected = new Set([
        ...config.agent.tools.flatMap(t => toolMap[t] ?? []),
        ...Object.entries(servers).flatMap(([name, s]) => s.tools.map(t => `${name}-${t}`)),
      ]);
      if ([...exposed].some(name => !expected.has(name))) throw new Error("Copilot configuration isolation failed: undeclared tools were loaded");
      for (const [name, server] of Object.entries(servers)) {
        for (const tool of server.tools) if (!exposed.has(`${name}-${tool}`)) throw new Error(`MCP server ${name}: selected tool is unavailable at runtime`);
      }
      for (const alias of config.agent.tools.filter(t => toolMap[t])) {
        // Shell management helpers vary by platform; Bash itself is required.
        for (const tool of alias === "execute" ? ["bash"] : toolMap[alias]) if (!exposed.has(tool)) throw new Error(`Copilot cannot supply declared capability ${alias}`);
      }
      let runtimeError;
      const unsubscribe = session.on("session.error", event => {
        runtimeError = event.data.message;
      });
      try {
        const response = await session.sendAndWait({ prompt: config.prompt }, config.timeout);
        if (runtimeError) throw new Error(runtimeError);
        return response?.data?.content;
      } finally {
        unsubscribe();
      }
    })();
    return await Promise.race([work, cancelled]);
  } finally {
    config.signal.removeEventListener("abort", abort);
    await session?.abort().catch(() => {});
    await client.stop();
  }
}
