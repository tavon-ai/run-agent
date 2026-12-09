// Authored agent files baked into the test image, just like a consumer image.
export const aliasId = (alias) => alias === "rEaD" ? "alias-mixed-read" : `alias-${alias}`;

export function profiles(remoteUrl) {
  const definitions = {
    reviewer: { tools: ["read"], body: "REVIEWER_INSTRUCTIONS: Review only the submitted prompt." },
    filename: { tools: ["read"], body: "FILENAME_INSTRUCTIONS" },
    display: { name: "Display Fixture", tools: ["read"], body: "DISPLAY_INSTRUCTIONS" },
    markdown: { tools: [], body: "# Fixture instructions\n\nPreserve **Markdown**, `code`, and café 🚀.\n\n```js\nreturn 42;\n```" },
    all: { tools: ["*"] },
    omitted: {},
    empty: { tools: [] },
    unknown: { tools: ["unknown-product-tool"] },
    read: { tools: ["read"] },
    edit: { tools: ["edit"] },
    execute: { tools: ["execute"] },
    search: { tools: ["search"] },
    csv: { tools: "read, search" },
    list: { tools: ["read", "search"] },
    model: { model: "anthropic/claude-fixture", tools: [] },
    annotations: { metadata: { owner: "ANNOTATION_NOT_INSTRUCTIONS" },
      "argument-hint": "HINT_NOT_INSTRUCTIONS", handoffs: [{ label: "Next", agent: "read", prompt: "HANDOFF_NOT_INSTRUCTIONS" }], tools: [] },
    delegate: { tools: ["agent"] },
    automatic: { description: "Automatic child fixture", tools: ["read"], "user-invocable": false },
    manual: { "disable-model-invocation": true, tools: [] },
    retired: { infer: false, tools: [] },
    precedence: { infer: false, "disable-model-invocation": false, tools: [] },
    skill: { tools: ["read"], skills: ["fixture-skill"] },
    dependency: { tools: ["read", "execute"], skills: ["dependency-review"] },
  };
  for (const names of Object.values({
    read: ["Read", "NotebookRead", "rEaD"],
    execute: ["shell", "Bash"],
    edit: ["Edit", "MultiEdit", "Write", "NotebookEdit"],
    agent: ["custom-agent", "Task"],
    search: ["Grep", "Glob"],
  })) {
    for (const alias of names) definitions[aliasId(alias)] = { tools: [alias] };
  }
  for (const type of ["local", "stdio"]) {
    definitions[`mcp-${type}`] = { tools: ["fixture/echo"], "mcp-servers": { fixture: {
      type, command: "node", args: ["/app/fixtures/mcp-server.mjs", "fixture-argument"], tools: ["*"],
      env: { FIXTURE_VALUE: "${COPILOT_MCP_FIXTURE_VALUE:-fallback-value}" },
    } } };
  }
  for (const type of ["http", "sse"]) {
    definitions[`mcp-${type}`] = { tools: ["fixture/echo"], "mcp-servers": { fixture: {
      type, url: `${remoteUrl}/${type === "http" ? "mcp" : "sse"}`, tools: ["*"],
      headers: { "X-Fixture": "$COPILOT_MCP_FIXTURE_VALUE" },
    } } };
  }
  for (const [name, tools] of [["mcp-wildcard", ["fixture/*"]], ["mcp-hidden", ["read"]]]) {
    definitions[name] = { ...definitions["mcp-http"], tools };
  }
  for (const [name, definition] of Object.entries(definitions)) {
    if (name !== "filename") definition.name ??= name;
  }
  return definitions;
}

export function agentFile({ body = "CONTAINER_AGENT_INSTRUCTIONS", ...frontmatter }) {
  // JSON is a valid YAML representation; csv below additionally tests authored YAML.
  return `---\n${JSON.stringify({ description: "Container integration fixture", approval: { default: "allow" }, ...frontmatter })}\n---\n${body}`;
}
