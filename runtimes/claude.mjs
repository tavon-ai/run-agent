import { query } from "@anthropic-ai/claude-agent-sdk";
import { join } from "node:path";
import { resolveMcp } from "./mcp.mjs";

// Translate portable capabilities into Claude tool names.
export const toolMap = {
  read: ["Read"],
  search: ["Grep", "Glob"],
  edit: ["Edit", "Write"],
  execute: ["Bash", "TaskOutput", "TaskStop"],
};

export const nativeMcpName = (server, tool) => `mcp__${server}__${tool}`;

export function options(config, servers) {
  const tools = config.agent.tools.flatMap(t => toolMap[t] ?? []);
  const mcpTools = Object.entries(servers).flatMap(([name, s]) => s.tools.map(t => nativeMcpName(name, t)));
  const allowed = new Set([...tools, ...mcpTools, ...(config.agent.skills.length ? ["Skill"] : [])]);
  const permit = (name, input) => allowed.has(name)
    && (name !== "Skill" || config.agent.skills.some(s => input?.skill === `run-agent:${s}`));
  return {
    model: config.model,
    cwd: config.workingDirectory,
    title: config.agent.name,
    env: {
      ...process.env,
      ...config.env,
      ANTHROPIC_BASE_URL: config.baseUrl,
      CLAUDE_CONFIG_DIR: join(config.state, "claude"),
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      ENABLE_TOOL_SEARCH: "false",
      // Do not let host provider routing/authentication flags select a different backend.
      CLAUDE_CODE_USE_BEDROCK: "0",
      CLAUDE_CODE_USE_VERTEX: "0",
      CLAUDE_CODE_USE_FOUNDRY: "0",
      ANTHROPIC_AUTH_TOKEN: undefined,
    },
    // Load only packaged configuration, not workspace or account defaults.
    settingSources: [],
    strictMcpConfig: true,
    persistSession: false,
    settings: {
      disableBundledSkills: true,
      disableClaudeAiConnectors: true,
      skillOverrides: { design: "off", doctor: "off" },
      enabledPlugins: Object.fromEntries(
        ["agents-md", "telemetry", "privacy", "plugin-authoring", "verbs"]
          .map(name => [`cc-plugin-${name}@builtin`, false]),
      ),
    },
    systemPrompt: { type: "preset", preset: "claude_code", append: config.agent.body },
    tools: [...tools, ...(config.agent.skills.length ? ["Skill"] : [])],
    allowedTools: [...allowed],
    disallowedTools: Object.entries(servers).flatMap(([name, s]) =>
      (s.offeredTools || []).filter(t => !s.tools.includes(t)).map(t => nativeMcpName(name, t))),
    skills: config.agent.skills.map(s => `run-agent:${s}`),
    plugins: config.agent.skills.length ? [{ type: "local", path: config.plugin }] : [],
    permissionMode: "dontAsk",
    canUseTool: async (name, input) => {
      if (permit(name, input)) return { behavior: "allow", updatedInput: input };
      console.error("run-agent: denied undeclared Claude tool request");
      return { behavior: "deny", message: "Tool is not declared by this agent" };
    },
    // Hooks backstop pre-approvals as well as requests reaching canUseTool.
    hooks: {
      PreToolUse: [{
        hooks: [async input => {
          if (permit(input.tool_name, input.tool_input)) return {};
          console.error("run-agent: denied undeclared Claude tool invocation");
          return {
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              permissionDecision: "deny",
              permissionDecisionReason: "Tool is not declared by this agent",
            },
          };
        }],
      }],
    },
    mcpServers: Object.fromEntries(Object.entries(servers).map(([name, s]) => [name, s.type === "stdio"
      ? { type: "stdio", command: s.command, args: s.args ?? [], env: s.env }
      : { type: s.type, url: s.url, headers: s.headers }])),
  };
}

export async function execute(config, dependencies = {}) {
  const servers = await (dependencies.resolveMcp || resolveMcp)(config);
  config.signal.throwIfAborted();
  // Forward the runner's shared cancellation signal to the SDK query.
  const abortController = new AbortController();
  const abort = () => abortController.abort();
  config.signal.addEventListener("abort", abort, { once: true });
  let stream;
  try {
    stream = (dependencies.query || query)({
      prompt: config.prompt,
      options: { ...options(config, servers), abortController },
    });
    let answer;
    let completed = false;
    for await (const message of stream) {
      config.signal.throwIfAborted();
      if (message.type === "system" && message.subtype === "init") {
        // Check the SDK's actual startup catalog before accepting results.
        const expected = options(config, servers);
        const allowed = new Set([...expected.allowedTools]);
        if (
          message.tools?.some(t => !allowed.has(t))
          || message.skills?.some(s => !expected.skills.includes(s))
          || message.mcp_servers?.some(s => !Object.hasOwn(servers, s.name))
          || message.plugins?.some(p => !config.agent.skills.length || p.name !== "run-agent")
        ) {
          throw new Error("Claude configuration isolation failed: undeclared tools, skills, plugins or MCP servers were loaded");
        }
        if (message.plugin_errors?.length) throw new Error("Claude selected plugin failed to load");
        for (const alias of config.agent.tools.filter(t => toolMap[t])) {
          const required = alias === "execute" ? ["Bash"] : toolMap[alias];
          for (const tool of required) if (!message.tools?.includes(tool)) throw new Error(`Claude cannot supply declared capability ${alias}`);
        }
        for (const skill of expected.skills) if (!message.skills?.includes(skill)) throw new Error("Claude selected skill failed to load");
        for (const name of Object.keys(servers)) {
          if (!message.mcp_servers?.some(s => s.name === name && s.status === "connected")) throw new Error(`MCP server ${name}: runtime connection failed`);
        }
      }
      if (message.type !== "result") continue;
      if (message.subtype !== "success" || message.is_error) {
        const detail = message.is_error && message.result ? message.result : message.errors?.join("; ");
        throw new Error(`Claude execution failed (${message.subtype})${detail ? `: ${detail}` : ""}`);
      }
      completed = true;
      answer = message.result;
    }
    if (!completed) throw new Error("Claude execution ended without a final result");
    return answer;
  } catch (error) {
    if (config.signal.aborted) throw config.signal.reason;
    throw error;
  } finally {
    config.signal.removeEventListener("abort", abort);
    stream?.close();
  }
}
