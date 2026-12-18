import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isMcpInputSchemaDeclarable, normalizeMcpInputSchema, toLlmContent } from "@earendil-works/pi-mcp";

const toolMap = {
  read: ["read"], search: ["grep", "find"], edit: ["edit", "write"], execute: ["bash"],
};

export function nativeToolNames(agent) {
  return agent.tools.flatMap(tool => Object.hasOwn(toolMap, tool) ? toolMap[tool] : []);
}

export async function systemPrompt(config) {
  // Preload just the staged bundles, even when no operational tools are allowed.
  const skills = await Promise.all(config.agent.bundles.map(async ({ name }) => {
    const directory = join(config.plugin, "skills", name);
    const instructions = await readFile(join(directory, "SKILL.md"), { encoding: "utf8", signal: config.signal });
    return `Packaged skill: ${name}\nResolve its relative paths against ${directory}.\n\n${instructions}`;
  }));
  return [config.agent.body, ...skills].join("\n\n");
}

export function mcpTools(connections, signal) {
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
