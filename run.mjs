import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { CopilotClient, approveAll } from "@microsoft/copilot-sdk";

export const usage = `Usage: run-agent <agent> <prompt>
Example: run-agent reviewer "Review the project in /workspace"
Configuration: see docs/configuration.md`;

export function readOnly(request) {
  return { kind: request.kind === "read" ? "approve-once" : "denied-interactively-by-user" };
}

// currentl supports only copilot and anthropic providers
export function configuration(args, env = process.env) {
  if (args.length !== 2 || args.some((arg) => !arg.trim())) throw new Error(usage);
  const provider = env.PROVIDER || "copilot";
  const permissions = env.PERMISSIONS || "read-only";
  const timeout = Number(env.TIMEOUT_MS || 300000);
  if (!["copilot", "anthropic"].includes(provider)) throw new Error("PROVIDER must be copilot or anthropic");
  if (!["read-only", "all"].includes(permissions)) throw new Error("PERMISSIONS must be read-only or all");
  if (!Number.isSafeInteger(timeout) || timeout <= 0) throw new Error("TIMEOUT_MS must be a positive safe integer");
  let anthropicBaseUrl = "https://api.anthropic.com";
  if (provider === "anthropic") {
    if (!env.ANTHROPIC_API_KEY?.trim()) throw new Error("ANTHROPIC_API_KEY is required for PROVIDER=anthropic");
    if (!env.MODEL?.trim() || env.MODEL === "auto") throw new Error("MODEL must be an explicit Anthropic model ID for PROVIDER=anthropic");
    if (env.ANTHROPIC_BASE_URL) {
      let url;
      try { url = new URL(env.ANTHROPIC_BASE_URL); } catch { /* Report the configuration key below. */ }
      if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
        throw new Error("ANTHROPIC_BASE_URL must be an HTTP(S) URL without credentials, query, or fragment");
      }
      anthropicBaseUrl = url.href.replace(/\/+$/, "");
    }
  }
  return {
    agent: args[0], prompt: args[1], timeout,
    session: {
      model: provider === "anthropic" ? `anthropic/${env.MODEL}` : env.MODEL || "auto",
      ...(provider === "anthropic" && {
        github: { capi: { enabled: false } },
        inference: {
          defaultProvider: "anthropic",
          providers: [{
            name: "anthropic", type: "anthropic",
            baseUrl: anthropicBaseUrl, apiKey: env.ANTHROPIC_API_KEY,
          }],
          models: [{ id: env.MODEL, provider: "anthropic" }],
        },
      }),
      workingDirectory: process.cwd(),
      agents: { directories: [resolve(env.AGENTS_DIR || fileURLToPath(new URL("./agents", import.meta.url)))] },
      ...(env.SKILLS_DIR && { skills: { directories: [resolve(env.SKILLS_DIR)] } }),
      hooks: { enableRepositoryHooks: false, enableHostHooks: false },
      permissions: { onRequest: permissions === "all" ? approveAll : readOnly },
    },
  };
}

export async function run(config, client = new CopilotClient({ mode: "coding-agent" })) {
  try {
    const session = await client.createSession(config.session);
    await session.rpc.agent.select({ name: config.agent });
    const response = await session.sendAndWait({ prompt: config.prompt }, config.timeout);
    if (!response?.data?.content?.trim()) throw new Error("Agent returned no response");
    return response.data.content;
  } finally {
    await client.stop();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length === 3 && ["--help", "-h"].includes(process.argv[2])) {
    console.log(usage);
  } else {
    try {
      console.log(await run(configuration(process.argv.slice(2))));
    } catch (error) {
      console.error(`run-agent: ${error.message}`);
      process.exitCode = 1;
    }
  }
}
