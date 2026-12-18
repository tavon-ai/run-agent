import { readFileSync, readdirSync, realpathSync, statSync, lstatSync } from "node:fs";
import { resolve, join, relative } from "node:path";
import { parseDocument } from "yaml";

export const runtimes = Object.freeze(["copilot", "claude", "pi", "pi-durable"]);
export const runtimeChoices = "copilot, claude, pi, or pi-durable";
export class ConfigurationError extends Error { exitCode = 2; }
const fail = (message) => { throw new ConfigurationError(message); };
const object = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const text = (x) => typeof x === "string" && x.trim().length > 0;
function keys(value, allowed, field) {
  if (!object(value)) fail(`${field} must be an object`);
  for (const key of Object.keys(value)) if (!allowed.includes(key)) fail(`${field}.${key} is not supported in this version`);
}
function list(value, field) {
  if (!Array.isArray(value) || value.some(x => !text(x)) || new Set(value).size !== value.length) fail(`${field} must be a YAML list of unique nonempty strings`);
  return value;
}
export function frontmatter(source, label) {
  const match = source.replace(/^\uFEFF/, "").match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/);
  if (!match) fail(`${label}: YAML frontmatter is required`);
  const doc = parseDocument(match[1], { uniqueKeys: true });
  if (doc.errors.length) fail(`${label}: invalid YAML frontmatter`);
  let data;
  try { data = doc.toJS({ maxAliasCount: 0 }); } catch { fail(`${label}: YAML aliases are not supported`); }
  if (!object(data)) fail(`${label}: frontmatter must be an object`);
  if (!match[2].trim()) fail(`${label}: Markdown instructions must be nonempty`);
  return { data, body: match[2].trim() };
}
export function substitute(value, env, field) {
  if (typeof value !== "string") fail(`${field} values must be strings`);
  if (value.includes("${{")) fail(`${field}: GitHub Actions substitutions are not supported`);
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (_, braced, fallback, bare) => {
    const name = braced || bare;
    if (fallback !== undefined && !env[name]) return fallback;
    if (env[name] === undefined) fail(`${field}: environment variable ${name} is unset`);
    return env[name];
  });
}
export function validateAgent(source, label = "agent", env = process.env) {
  const { data: a, body } = frontmatter(source, label);
  keys(a, ["name", "description", "tools", "skills", "approval", "mcp-servers", "model", "runtime"], label);
  for (const field of ["name", "description"]) if (!text(a[field])) fail(`${label}.${field} must be nonempty`);
  keys(a.approval, ["default"], `${label}.approval`);
  if (a.approval.default !== "allow") fail(`${label}.approval.default: only allow is supported in this version`);
  list(a.tools, `${label}.tools`);
  const skills = list(a.skills ?? [], `${label}.skills`);
  for (const name of skills) if (name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) fail(`${label}.skills: invalid bundle name`);
  if (a.model !== undefined && (!text(a.model) || !/^(anthropic|copilot)\/[^\s/]+$/.test(a.model) || a.model === "copilot/auto")) fail(`${label}.model must be provider-qualified (anthropic/<id> or copilot/<id>); authored auto is unsupported`);
  if (a.runtime !== undefined && !runtimes.includes(a.runtime)) fail(`${label}.runtime must be ${runtimeChoices}`);
  const servers = a["mcp-servers"] ?? {};
  if (!object(servers)) fail(`${label}.mcp-servers must be an object`);
  const mcp = Object.create(null);
  for (const [name, s] of Object.entries(servers)) {
    if (!/^[A-Za-z0-9_-]+$/.test(name) || name.includes("__") || ["constructor", "prototype"].includes(name)) fail(`${label}: invalid MCP server name`);
    const local = ["local", "stdio"].includes(s?.type);
    keys(s, local ? ["type", "command", "args", "env", "tools"] : ["type", "url", "headers", "tools"], `mcp-servers.${name}`);
    if (!["local", "stdio", "http", "sse"].includes(s.type)) fail(`mcp-servers.${name}.type is unsupported`);
    const permitted = list(s.tools, `mcp-servers.${name}.tools`);
    if (permitted.some(t => t !== "*" && !/^[A-Za-z0-9_-]+$/.test(t)) || (permitted.includes("*") && permitted.length !== 1)) fail(`mcp-servers.${name}.tools: invalid selector`);
    if (local) {
      if (!text(s.command)) fail(`mcp-servers.${name}.command is required`);
      if (s.args !== undefined && (!Array.isArray(s.args) || s.args.some(x => typeof x !== "string"))) fail(`mcp-servers.${name}.args must be strings`);
    } else {
      try { if (!["http:", "https:"].includes(new URL(s.url).protocol)) throw Error(); } catch { fail(`mcp-servers.${name}.url must be HTTP(S)`); }
    }
    const field = local ? "env" : "headers";
    if (s[field] !== undefined && !object(s[field])) fail(`mcp-servers.${name}.${field} must be an object`);
    mcp[name] = { ...s, type: local ? "stdio" : s.type, [field]: Object.fromEntries(Object.entries(s[field] ?? {}).map(([k, v]) => [k, substitute(v, env, `mcp-servers.${name}.${field}`)])) };
  }
  for (const tool of a.tools) {
    if (["read", "search", "edit", "execute"].includes(tool)) continue;
    const match = tool.match(/^([^/]+)\/([^/]+)$/);
    if (!match || !mcp[match[1]] || (match[2] !== "*" && !/^[A-Za-z0-9_-]+$/.test(match[2]))) fail(`${label}.tools: unsupported tool or undeclared MCP server: ${tool}`);
    const permitted = mcp[match[1]].tools;
    if (match[2] !== "*" && !permitted.includes("*") && !permitted.includes(match[2])) fail(`${label}.tools: ${tool} is excluded by the server tools policy`);
  }
  return { name: a.name, description: a.description, body, tools: a.tools, skills, approval: a.approval, model: a.model, runtime: a.runtime, mcp };
}
export function loadAgent(directory, name, skillsDirectory, env = process.env) {
  let files;
  try { files = readdirSync(directory).filter(f => f.endsWith(".agent.md")).sort(); } catch { fail(`Agent directory cannot be read: ${directory}`); }
  const agents = new Map();
  for (const file of files) {
    let source;
    try {
      const path = realpathSync(join(directory, file));
      if (relative(realpathSync(directory), path).startsWith("..")) throw Error();
      source = readFileSync(path, "utf8");
    } catch { fail(`Invalid packaged agent file: ${file}`); }
    const agent = validateAgent(source, file, env);
    if (agents.has(agent.name)) fail(`Duplicate agent name: ${agent.name}`);
    agents.set(agent.name, agent);
  }
  const agent = agents.get(name);
  if (!agent) fail(`Agent not found by frontmatter name: ${name} (*.agent.md only)`);
  agent.bundles = agent.skills.map(name => {
    let path, source;
    try {
      path = realpathSync(resolve(skillsDirectory, name));
      const root = realpathSync(skillsDirectory);
      if (relative(root, path).startsWith("..") || !statSync(path).isDirectory()) throw Error();
      const validateTree = directory => {
        for (const entry of readdirSync(directory)) {
          const item = join(directory, entry);
          const stat = lstatSync(item);
          if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) throw Error();
          if (stat.isDirectory()) validateTree(item);
        }
      };
      validateTree(path);
      source = readFileSync(join(path, "SKILL.md"), "utf8");
    } catch { fail(`Missing or invalid skill bundle: ${name}`); }
    const { data } = frontmatter(source, `skill ${name}`);
    keys(data, ["name", "description", "license", "compatibility", "metadata"], `skill ${name}`);
    if (data.name !== name || !text(data.description) || name.length > 64 || data.description.length > 1024) fail(`Invalid skill metadata: ${name}`);
    for (const field of ["license", "compatibility"]) if (data[field] !== undefined && !text(data[field])) fail(`skill ${name}.${field} must be a string`);
    if (data.metadata !== undefined && (!object(data.metadata) || Object.values(data.metadata).some(v => typeof v !== "string"))) fail(`skill ${name}.metadata must be a string map`);
    return { name, path, description: data.description };
  });
  return agent;
}
