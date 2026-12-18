import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createAgentSession, createExtensionRuntime, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { isMcpInputSchemaDeclarable, normalizeMcpInputSchema, toLlmContent } from "@earendil-works/pi-mcp";
import { connectMcp } from "./mcp.mjs";

const toolMap = {
  read: ["read"], search: ["grep", "find"], edit: ["edit", "write"], execute: ["bash"],
};

async function resources(config) {
  // Preload just the staged bundles, even when no operational tools are allowed.
  const skills = await Promise.all(config.agent.bundles.map(async ({ name }) => {
    const directory = join(config.plugin, "skills", name);
    const instructions = await readFile(join(directory, "SKILL.md"), { encoding: "utf8", signal: config.signal });
    return `Packaged skill: ${name}\nResolve its relative paths against ${directory}.\n\n${instructions}`;
  }));
  const extensions = { extensions: [], errors: [], runtime: createExtensionRuntime() };
  return {
    getExtensions: () => extensions,
    getSkills: () => ({ skills: [], diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => [config.agent.body, ...skills].join("\n\n"),
    getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [],
    getAppendSystemPromptSources: () => [],
    extendResources: () => {},
    reload: async () => {},
  };
}

function mcpTools(connections, signal) {
  return connections.flatMap(({ name, client, tools }) => tools.map(tool => {
    // A fixed prefix keeps server names starting with '-' from becoming Pi tool modifiers.
    const nativeName = `mcp_${name}-${tool.name}`;
    if (nativeName.length > 64 || !isMcpInputSchemaDeclarable(tool.inputSchema)) {
      throw new Error(`MCP server ${name}: selected tool cannot be represented in Pi`);
    }
    const label = `${name}/${tool.name}`;
    return {
      name: nativeName,
      label,
      description: tool.description || `MCP tool ${label}`,
      parameters: normalizeMcpInputSchema(tool.inputSchema),
      async execute(_id, args, toolSignal) {
        const callSignal = toolSignal ? AbortSignal.any([signal, toolSignal]) : signal;
        let result;
        try {
          callSignal.throwIfAborted();
          result = await client.callTool({ name: tool.name, arguments: args }, undefined, { signal: callSignal });
        } catch {
          callSignal.throwIfAborted();
          throw new Error(`MCP tool ${label}: call failed`);
        }
        const content = toLlmContent(result);
        if (!content.length) content.push({ type: "text", text: result.isError ? "MCP tool returned an error" : "MCP tool returned no content" });
        return { content, isError: result.isError, details: {} };
      },
    };
  }));
}

export async function execute(config) {
  const { signal, workingDirectory: cwd } = config;
  const mcp = await connectMcp(config);
  let session, unsubscribe;
  const abort = () => { void session.abort().catch(() => {}); };
  try {
    const customTools = mcpTools(mcp.connections, signal);
    const tools = [...config.agent.tools.flatMap(t => Object.hasOwn(toolMap, t) ? toolMap[t] : []), ...customTools.map(t => t.name)];
    const modelRuntime = await ModelRuntime.create({ authPath: join(config.state, "pi-auth.json"), modelsPath: null, refreshOnCreate: false, signal });
    await modelRuntime.setRuntimeApiKey("anthropic", config.env.ANTHROPIC_API_KEY, { signal });
    // Keep catalog metadata when available. Explicit IDs not yet in Pi's catalog
    // must still reach the provider unchanged, rather than fall back to another model.
    const known = modelRuntime.getModel("anthropic", config.model);
    modelRuntime.registerProvider("anthropic", {
      baseUrl: config.baseUrl,
      api: "anthropic-messages",
      models: [{
        name: config.model, reasoning: false, input: ["text", "image"],
        contextWindow: 200000, maxTokens: 8192, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        ...known, id: config.model, baseUrl: config.baseUrl,
      }],
    });
    const model = modelRuntime.getModel("anthropic", config.model);
    if (!model) throw new Error("Pi could not configure the selected model");
    ({ session } = await createAgentSession({
      cwd, agentDir: config.state, model, modelRuntime, thinkingLevel: "off",
      sessionManager: SessionManager.inMemory(cwd),
      settingsManager: SettingsManager.inMemory({ compaction: { enabled: false }, cacheWarming: "off", retry: { enabled: false } }),
      resourceLoader: await resources(config),
      tools, customTools,
    }));
    const exposed = new Set(session.getActiveToolNames());
    if (exposed.size !== tools.length || tools.some(name => !exposed.has(name))) {
      throw new Error("Pi configuration isolation failed: active tools do not match the manifest");
    }
    signal.addEventListener("abort", abort, { once: true });
    // Also cover cancellation while Pi is between prompt preflight and starting its loop.
    unsubscribe = session.subscribe(event => {
      if (event.type === "agent_start" && signal.aborted) abort();
    });
    signal.throwIfAborted();
    await session.prompt(config.prompt, { expandPromptTemplates: false });
    signal.throwIfAborted();
    const last = session.messages.at(-1);
    if (last?.role !== "assistant" || last.stopReason !== "stop") {
      throw new Error(last?.stopReason === "error" ? "Pi inference failed" : "Pi returned no complete final answer");
    }
    return session.getLastAssistantText();
  } finally {
    signal.removeEventListener("abort", abort);
    unsubscribe?.();
    try { session?.dispose(); }
    finally { await mcp.close(); }
  }
}
