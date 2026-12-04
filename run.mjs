import { access } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

export const usage = `Usage: run-agent <agent> <prompt>

Example: run-agent reviewer "Review the project in /workspace"

Environment:
  PROVIDER             copilot (default) or anthropic
  COPILOT_GITHUB_TOKEN  GitHub token with Copilot access (copilot provider)
  ANTHROPIC_API_KEY    Anthropic API key (anthropic provider; runtime only)
  AGENTS_DIR           Agent definitions (default: ./agents beside run.mjs; /app/agents in Docker)
  SKILLS_DIR           Skill bundles directory (default: /app/skills in Docker; unset locally)
  MODEL                Model identifier (default: auto; required for anthropic)
  PERMISSIONS          read-only (default) or all (trusted agents only)
  TIMEOUT_MS           Response timeout (default: 300000)
`;

export function configuration(args, env = process.env) {
  if (args.length !== 2 || !args[0].trim() || !args[1].trim()) {
    throw new Error(usage);
  }
  const permissions = env.PERMISSIONS || "read-only";
  if (!["read-only", "all"].includes(permissions)) {
    throw new Error("PERMISSIONS must be read-only or all");
  }
  const timeout = Number(env.TIMEOUT_MS || 300000);
  if (!Number.isSafeInteger(timeout) || timeout <= 0) {
    throw new Error("TIMEOUT_MS must be a positive safe integer");
  }
  const provider = env.PROVIDER || "copilot";
  if (!["copilot", "anthropic"].includes(provider)) {
    throw new Error("PROVIDER must be copilot or anthropic");
  }
  if (provider === "anthropic" && !env.ANTHROPIC_API_KEY?.trim()) {
    throw new Error("ANTHROPIC_API_KEY is required for PROVIDER=anthropic");
  }
  if (provider === "anthropic" && (!env.MODEL?.trim() || env.MODEL === "auto")) {
    throw new Error("MODEL must be an explicit Anthropic model ID for PROVIDER=anthropic");
  }
  return {
    provider,
    apiKey: provider === "anthropic" ? env.ANTHROPIC_API_KEY : undefined,
    agent: args[0], prompt: args[1], permissions, timeout,
    directory: resolve(env.AGENTS_DIR || fileURLToPath(new URL("./agents", import.meta.url))),
    skillsDirectory: env.SKILLS_DIR ? resolve(env.SKILLS_DIR) : undefined,
    model: env.MODEL || "auto",
  };
}

export function readOnly(request) {
  return { kind: request.kind === "read" ? "approve-once" : "denied-interactively-by-user" };
}

export async function run(config, client, approveAll) {
  try {
    const session = await client.createSession({
      model: config.provider === "anthropic" ? `anthropic/${config.model}` : config.model,
      ...(config.provider === "anthropic" && {
        github: { capi: { enabled: false } },
        inference: {
          defaultProvider: "anthropic",
          providers: [{
            name: "anthropic", type: "anthropic",
            baseUrl: "https://api.anthropic.com", apiKey: config.apiKey,
          }],
          models: [{ id: config.model, provider: "anthropic" }],
        },
      }),
      workingDirectory: process.cwd(),
      agents: { directories: [config.directory] },
      ...(config.skillsDirectory && { skills: { directories: [config.skillsDirectory] } }),
      hooks: { enableRepositoryHooks: false, enableHostHooks: false },
      permissions: { onRequest: config.permissions === "all" ? approveAll : readOnly },
    });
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
      const config = configuration(process.argv.slice(2));
      await access(config.directory);
      const { CopilotClient, approveAll } = await import("@microsoft/copilot-sdk");
      console.log(await run(config, new CopilotClient({ mode: "coding-agent" }), approveAll));
    } catch (error) {
      console.error(`run-agent: ${error.message}`);
      process.exitCode = 1;
    }
  }
}
