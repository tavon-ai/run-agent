import { fileURLToPath } from "node:url";
import { resolve, join } from "node:path";
import { mkdir, mkdtemp, rm, cp, writeFile } from "node:fs/promises";
import { ConfigurationError, loadAgent, runtimeChoices, runtimes } from "./agent.mjs";

export const usage = `Usage: run-agent <agent> <prompt>
Example: run-agent reviewer "Review the project in /workspace"
Configuration: see docs/configuration.md`;
const invalid = message => { throw new ConfigurationError(message); };
export function configuration(args, env = process.env, loader = loadAgent) {
  if (args.length !== 2 || args.some(arg => !arg.trim())) invalid(usage);
  if (env.PERMISSIONS !== undefined) invalid("PERMISSIONS is not supported; declare approval.default: allow in the manifest.");
  const timeout = Number(env.TIMEOUT_MS || 300000);
  if (!Number.isSafeInteger(timeout) || timeout <= 0) invalid("TIMEOUT_MS must be a positive safe integer");
  const agent = loader("/app/agents", args[0], "/app/skills", env);
  if (agent.runtime !== undefined && env.RUNTIME !== undefined && env.RUNTIME !== agent.runtime) invalid("RUNTIME conflicts with the authored runtime");
  const runtime = agent.runtime ?? env.RUNTIME;
  if (runtime === undefined || runtime === "") invalid("Runtime is required; set runtime in the agent definition or RUNTIME in the environment");
  if (!runtimes.includes(runtime)) invalid(`RUNTIME must be ${runtimeChoices}`);
  const authored = agent.model?.split("/");
  const provider = authored?.[0] || env.PROVIDER || (runtime === "copilot" ? "copilot" : "anthropic");
  const model = authored?.[1] || env.MODEL || (provider === "copilot" ? "auto" : undefined);
  if (!["copilot", "anthropic"].includes(provider)) invalid("PROVIDER must be copilot or anthropic");
  if (authored && ((env.PROVIDER !== undefined && env.PROVIDER !== provider) || (env.MODEL !== undefined && env.MODEL !== model))) invalid("MODEL or PROVIDER conflicts with the authored model");
  if (runtime !== "copilot" && provider !== "anthropic") invalid(`RUNTIME=${runtime} requires the anthropic provider`);
  if (!model?.trim() || (provider === "anthropic" && model === "auto")) invalid("MODEL must be an explicit model ID for the Anthropic provider");
  const keyName = provider === "anthropic" ? "ANTHROPIC_API_KEY" : "COPILOT_GITHUB_TOKEN";
  if (!env[keyName]?.trim()) invalid(`${keyName} is required for provider ${provider}`);
  let baseUrl = "https://api.anthropic.com";
  if (env.ANTHROPIC_BASE_URL) {
    let url;
    try { url = new URL(env.ANTHROPIC_BASE_URL); } catch { /* validated below */ }
    if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) invalid("ANTHROPIC_BASE_URL must be an HTTP(S) URL without credentials, query, or fragment");
    baseUrl = url.href.replace(/\/+$/, "");
  }
  return { agent, prompt: args[1], runtime, provider, model, timeout, baseUrl,
    env: { ...env }, workingDirectory: process.cwd(), stateDirectory: "/var/lib/run-agent" };
}

export async function run(config, dependencies = {}) {
  await mkdir(config.stateDirectory, { recursive: true, mode: 0o700 });
  const state = await mkdtemp(join(config.stateDirectory, "run-"));
  const controller = new AbortController();
  const abort = reason => controller.abort(reason);
  const terminate = () => abort(new Error("Agent execution cancelled by signal"));
  process.once("SIGINT", terminate);
  process.once("SIGTERM", terminate);
  const timer = setTimeout(() => abort(new Error(`Agent execution timed out after ${config.timeout}ms`)), config.timeout);
  try {
    // Copy only selected bundles, preserving all relative script/reference paths.
    const plugin = join(state, "plugin");
    await mkdir(join(plugin, ".claude-plugin"), { recursive: true });
    await writeFile(join(plugin, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "run-agent", version: "1.0.0" }));
    for (const bundle of config.agent.bundles) await cp(bundle.path, join(plugin, "skills", bundle.name), { recursive: true, dereference: true });
    const adapter = dependencies.adapter || (await import(`./runtimes/${config.runtime}.mjs`)).execute;
    const answer = await adapter({ ...config, state, plugin, signal: controller.signal }, dependencies);
    if (controller.signal.aborted) throw controller.signal.reason;
    if (typeof answer !== "string" || !answer.trim()) throw new Error("Agent returned no final answer");
    return answer;
  } finally {
    clearTimeout(timer);
    process.removeListener("SIGINT", terminate);
    process.removeListener("SIGTERM", terminate);
    await rm(state, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length === 3 && ["--help", "-h"].includes(process.argv[2])) console.log(usage);
  else {
    try { console.log(await run(configuration(process.argv.slice(2)))); }
    catch (error) {
      console.error(`run-agent: ${error.message}`);
      process.exitCode = error instanceof ConfigurationError ? 2 : 1;
    }
  }
}
