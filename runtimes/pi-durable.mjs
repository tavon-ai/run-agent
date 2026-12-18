import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { createReadTool, createGrepTool, createFindTool, createEditTool, createWriteTool, createBashTool } from "@earendil-works/pi-coding-agent";
import { AssistantEntry, createRegistry, defineExtension, defineTool, Harness, MemoryStorage, section } from "@earendil-works/pi-durable";
import { connectMcp } from "./mcp.mjs";
import { mcpTools, nativeToolNames, systemPrompt } from "./pi-shared.mjs";

// Keep Pi's tool schemas and behavior (including image handling, search, and
// process cleanup). Durable owns the model loop, tool scheduling and transcript.
const factories = {
  read: createReadTool, grep: createGrepTool, find: createFindTool,
  edit: createEditTool, write: createWriteTool, bash: createBashTool,
};

function adaptTool(tool, { signal, workingDirectory: cwd }, model) {
  return defineTool({
    name: tool.name, description: tool.description, parameters: tool.parameters,
    prepareArguments: tool.prepareArguments, executionMode: tool.executionMode,
    callers: ["model"], replay: "unsafe",
    async execute(args, api, context) {
      const callSignal = context.abortSignal ? AbortSignal.any([signal, context.abortSignal]) : signal;
      callSignal.throwIfAborted();
      // Pi's shell tool uses this context for its PI_* session variables.
      const sessionManager = { getSessionId: () => api.conversationId, getSessionFile: () => undefined };
      const result = await tool.execute(api.callId, args, callSignal, undefined, { cwd, model, sessionManager, thinkingLevel: "off" });
      return { output: result.content, isError: result.isError };
    },
  });
}

function configureModel(config) {
  const provider = anthropicProvider();
  const known = provider.getModels().find(model => model.id === config.model);
  const model = {
    name: config.model, api: "anthropic-messages", provider: "anthropic",
    reasoning: false, input: ["text", "image"], contextWindow: 200000, maxTokens: 8192,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    ...known, id: config.model, baseUrl: config.baseUrl,
  };
  const models = createModels();
  models.setProvider({
    ...provider, baseUrl: config.baseUrl,
    getModels: () => [model], getAllModels: () => [model],
    auth: {
      apiKey: {
        name: "Anthropic API key",
        resolve: () => ({ auth: { apiKey: config.env.ANTHROPIC_API_KEY }, source: "ANTHROPIC_API_KEY" }),
      },
    },
  });
  return { models, model };
}

export async function execute(config) {
  const { signal, workingDirectory: cwd } = config;
  const mcp = await connectMcp(config);
  const context = withAbortSignal(signal, BACKGROUND_CONTEXT);
  let harness, root;
  try {
    const { models, model } = configureModel(config);
    const tools = [
      ...nativeToolNames(config.agent).map(name => factories[name](cwd)),
      ...mcpTools(mcp.connections, signal),
    ].map(tool => adaptTool(tool, config, model));
    const prompt = await systemPrompt(config);
    const extension = defineExtension({
      name: "run-agent", tools, sections: [section("run-agent", () => prompt, { tag: false })],
    });
    const registry = createRegistry();
    registry.install(extension);
    harness = await Harness.open(new MemoryStorage(), {
      models, registry,
      settings: { compaction: { enabled: false }, retry: { enabled: false }, stream: { maxRetries: 0 } },
    }, context);
    root = await harness.root(context, {
      agent: { cwd, model: { provider: "anthropic", modelId: model.id }, thinkingLevel: "off", extensions: [extension], tools },
    });
    const active = await root.agent(context);
    const exposed = new Set(active.tools.map(tool => tool.name));
    if (active.callable.length || exposed.size !== tools.length || tools.some(tool => !exposed.has(tool.name))) {
      throw new Error("Pi Durable configuration isolation failed: active tools do not match the manifest");
    }

    signal.throwIfAborted();
    const submission = await root.submit({ type: "input", content: config.prompt }, context);
    const settled = await submission.wait(context);
    if (settled.reason === "nothing_to_answer") throw new Error("Agent returned no final answer");
    if (settled.status !== "done" || settled.type !== "input") throw new Error("Pi Durable inference failed");
    const answer = await root.commit(tx => tx.entry(AssistantEntry, settled.answer), context);
    const last = answer?.model?.[0];
    if (last?.role !== "assistant" || last.stopReason !== "stop") {
      throw new Error("Pi Durable returned no complete final answer");
    }
    return last.content.filter(block => block.type === "text").map(block => block.text).join("\n");
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    try {
      // A cancelled wait doesn't stop the run. Abort the conversation using a
      // live cleanup context before disposing of the harness and MCP clients.
      try { if (signal.aborted) await root?.abort(BACKGROUND_CONTEXT); }
      finally { await harness?.close(BACKGROUND_CONTEXT); }
    } finally { await mcp.close(); }
  }
}
