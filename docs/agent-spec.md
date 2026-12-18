# Portable agent specification — version 1

This document is the normative `run-agent` contract. Version 1 is identified by
this document, not a frontmatter field. The shared loader is authoritative; SDK
native file parsers are not used for agent definitions.

## Files and identity

Definitions are UTF-8 `*.agent.md` files directly inside `/app/agents`. Each file
contains YAML frontmatter delimited by lines containing `---`, followed by
nonempty Markdown instructions. Duplicate YAML keys and YAML aliases fail.
All definitions in this directory are validated before selection. `name` must be
unique across filenames. The CLI selects the exact, case-sensitive frontmatter
name, never a filename or a display-name alias. Plain `.md` files are ignored.
There is no discovery outside the configured directory.

```yaml
---
name: reviewer
description: Review code for correctness
tools: [read, search, execute]
skills: [dependency-review]
approval:
  default: allow
model: anthropic/claude-sonnet-4-5
---
Review the supplied code. Do not modify files. Use dependency-review for Node.js.
```

## Complete field contract

| Field | Type | Required / default |
| --- | --- | --- |
| `name` | Nonempty string | Required, unique selection identity |
| `description` | Nonempty string | Required |
| Markdown body | Nonempty Markdown | Required; main-agent instructions |
| `tools` | YAML list of unique nonempty strings | Required; `[]` means no operational tools |
| `skills` | YAML list of unique bundle names | Optional, `[]` |
| `approval` | Object containing only `default: allow` | Required, no implicit default |
| `mcp-servers` | Map of server configurations below | Optional, `{}` |
| `runtime` | `copilot`, `claude`, `pi`, or `pi-durable` | Optional in the definition; otherwise `RUNTIME` is required |
| `model` | `anthropic/<id>` or `copilot/<id>` | Optional, execution-setting fallback |

Every unknown field fails with a field-specific error. In particular `prompt`,
`metadata`, `target`, `argument-hint`, `handoffs`, `infer`, `user-invocable`, and
`disable-model-invocation` are unsupported even if their values appear harmless.
Instructions belong in the body, not a `prompt` field.

## Tools and deterministic translation

Only the four case-sensitive aliases below are accepted in v1. There are **no
additional compatible aliases** (including `view`, `bash`, `Grep`, and `Glob`).

| Capability | Copilot native tools | Claude native tools | Pi and Pi Durable tools |
| --- | --- | --- | --- |
| `read` | `view` | `Read` | `read` |
| `search` | `grep`, `glob` | `Grep`, `Glob` | `grep`, `find` |
| `edit` | `edit`, `create` | `Edit`, `Write` | `edit`, `write` |
| `execute` | `bash`, available `read_bash`, `write_bash`, `stop_bash`, `list_bash` helpers | `Bash`, available `TaskOutput`, `TaskStop` helpers | `bash` |

Helpers are part of the execution capability; their availability is SDK/platform
specific. File viewing, search syntax, and edit semantics differ between SDKs.
Required primary tools must be available; there is no model/tool substitution.
`web`, `agent`, `todo`, scalar CSV lists, unknown aliases, and wildcard aliases
fail. A server-qualified MCP selector is the only additional tool form.

Tool lists are availability constraints, independent of permission approval.
Empty lists never become inherited access. Skills may imply skill-loading
infrastructure only: Claude's `Skill` tool loads selected skills on demand;
Copilot, Pi, and Pi Durable preload selected skill instructions into the main agent's context.
No skill can add operational tools. Delegation is not supported.

The body is applied to the main agent. Copilot uses the SDK's append-mode
foundation prompt plus the inline selected agent prompt. Claude explicitly uses
the `claude_code` system-prompt preset and appends the body. Pi and Pi Durable
use the body and preloaded skills as their system prompt.

## Skills

A selected name resolves to exactly `/app/skills/<name>/SKILL.md`. Names are
lowercase ASCII letters/digits separated by single hyphens, at most 64 characters.
The real bundle directory must remain inside `/app/skills`. Bundle contents must
be regular files/directories, without symlinks or special files, so staging cannot
follow references into host files. Missing/invalid bundles fail before execution. There is one resolution location per name, no
precedence search. Unselected bundles are not registered or parsed.

`SKILL.md` uses YAML frontmatter plus a nonempty instruction body. Required
metadata is `name` (matching the directory) and `description` (1–1024 characters).
Optional fields are nonempty string `license`, nonempty string `compatibility`,
and `metadata` (a string-to-string map). Other fields, including `allowed-tools`,
are rejected; third-party harness extensions are not implicitly compatible.

Only selected bundles are copied intact into private per-run state. Scripts and
references retain their bundle-relative paths. Copilot receives this isolated
skill root and selected names, with built-in skills disabled. Claude receives a
local plugin named `run-agent` and an exact skill filter mapping each portable
name to `run-agent:<name>`. Built-in skills/plugins are disabled explicitly.
Declaration means availability, not guaranteed invocation. Instructions must
state when use is mandatory. Bundled-script execution requires `execute`.
Skills should reference bundled resources relative to their own directory, not
the task working directory. Selecting skills does not restrict filesystem access
to other bundles: tools may still read packaged files as task data.

## Approval and trust

`approval` and its `default` member are required. Version 1 supports only `allow`.
`ask`, `default: ask`, and unknown approval keys fail as unsupported in this
version. `PERMISSIONS`, even when empty, is a configuration error. Declare
`approval.default: allow` in the agent definition; there is no operator tool allowlist.

Adapters preapprove only declared capabilities, selected MCP tools, and selected
skill-loading infrastructure. Other requests are denied without prompting. Copilot uses a selective permission handler: read requests cover
both read and search (the permission kind does not distinguish them); exact tool
hiding and a native-name PreToolUse backstop distinguish the capabilities. Its MCP permission names are normalized
from `<server>-<tool>`. Claude uses `dontAsk`, exact allowed tools, a selective
fallback callback, and a `PreToolUse` backstop that also covers auto-approved calls.
Pi and Pi Durable register only selected tool definitions and verify the active
tool set before prompting. The runner never reads stdin.

This targets **trusted unattended/remote execution**, not sandboxing. Tools can
use process-accessible files, credentials, processes, and networks. `execute`
can read, write, and use the network without any other alias. Markdown guidance
is not an access-control boundary. Use container mounts, isolation, credentials,
network policy, and platform deadlines for containment. Local MCP processes are
trusted packaged code; remote MCP servers receive model-supplied data.

## Runtime and models

Both `runtime` and `model` are optional and independently configurable. An authored
`runtime` selects the SDK execution engine and is authoritative: `RUNTIME` must
be unset or exactly match. Without it, `RUNTIME` is required. There is no default
runtime; missing or empty runtime configuration fails before execution.
The model's provider prefix does not select the runtime. The resolved runtime and
provider must be compatible according to the table below.

An authored model must have a supported provider prefix and a nonempty model ID
without whitespace or `/`. `copilot/auto` is not valid authored configuration.
The provider and ID are authoritative. `MODEL` (an unqualified ID) and `PROVIDER`
must be unset or exactly match. No name translation or fallback occurs.

| Provider | Copilot runtime | Claude runtime | Pi and Pi Durable runtimes |
| --- | --- | --- | --- |
| `anthropic` | Anthropic API key, Copilot BYOK inference | Anthropic API key | Anthropic API key |
| `copilot` | Copilot GitHub token | Configuration error | Configuration error |

Without an authored model, `MODEL`/`PROVIDER` apply. Provider defaults to `copilot`
for the Copilot runtime and `anthropic` for Claude, Pi, and Pi Durable. Copilot defaults to `MODEL=auto`;
Anthropic requires an explicit model ID. Copilot inline agents use model policy
`required`. The runner maintains no model registry: provider rejection is a
runtime failure, not a validation error. IDs are passed unchanged.

## MCP

Server names use ASCII letters, digits, hyphens, and underscores, without `__`
(to keep native Claude names reversible). Selected tool names use ASCII letters,
digits, hyphens, and underscores; tools requiring native name sanitization or
colliding native identities fail rather than being renamed. Each entry requires a `type` and a
`tools` YAML list: `['*']` or unique individual server tool names. Empty lists
permit nothing. Unknown fields fail.

| Type | Fields besides `type` and `tools` |
| --- | --- |
| `local`, `stdio` | Required nonempty `command`; optional string-list `args`, string-map `env` |
| `http`, `sse` | Required HTTP(S) `url`; optional string-map `headers` |

An agent selects `<server>/<tool>` or `<server>/*`. The server must be declared.
Exposure is the intersection with the server's own `tools` policy. A directly
selected tool excluded by that policy fails validation. Servers with no selected
tools are never connected. Wildcards elsewhere, including mixed per-server
wildcard/name lists, fail. Server-qualified names translate to Copilot's native
server tools, Claude's `mcp__<server>__<tool>` names, or `mcp_<server>-<tool>`
for Pi and Pi Durable. Both Pi runtimes reject names over Anthropic's
64-character tool name limit and schemas that cannot be declared as model tools.

The shared loader substitutes `$NAME`, `${NAME}`, and `${NAME:-default}` in
`env` and `headers` values only. Defaults apply to unset or empty values; an
unset variable without a default fails. GitHub Actions `${{ ... }}` expressions
fail. Secrets belong in execution inputs, never manifests/images. Header and
environment values are not logged.

Selected servers are probed via the MCP SDK to list offered tools and detect
connection/missing-tool errors before model execution. Copilot and Claude then
reconnect with an explicit selected-tool filter. Pi and Pi Durable retain the
validated connection and register only the selected tools. For portability, local commands
and remote servers must tolerate repeated startup or connections.
Processes inherit the runner's environment with declared additions/overrides;
HTTP/SSE receive only explicitly configured headers. No runtime dependency
installation is provided. Built-in GitHub/Playwright services are not supplied.

## Configuration isolation and failures

Copilot uses `empty` mode, explicit per-run persistence, inline agent definitions,
disabled configuration discovery, custom instructions, on-demand instruction
discovery, and repository/host hooks. Claude uses empty settings sources, a private
config directory, disabled auto memory, strict MCP configuration, no cloud
connectors, and explicit disabling of bundled plugins/skills. Pi uses in-memory
settings and sessions, private credentials, and a resource loader that does not
discover ambient instructions, extensions, templates, skills, or MCP servers.
Pi Durable opens an in-memory harness with a private extension registry and only
explicitly registered tools and prompt sections. Ambient files may still be
explicitly read as task data; they are not automatic configuration.

Exit codes: `0` success, `1` runtime/provider/timeout/cancellation/incomplete-output
failure, `2` invalid invocation/configuration/manifest. `3` is reserved for future
approval suspension and is never returned in v1. Empty final answers fail. Stdout
contains only the final answer; diagnostics go to stderr. `TIMEOUT_MS` covers
execution including SDK/MCP startup and cancels, rather than only limiting a
response wait. Cleanup may take additional time; platform hard deadlines remain
necessary. See [SDK findings](development.md#sdk-findings) for verified scope and
[release checks](development.md#release-checks) for outstanding verification.

## Differences from GitHub custom agents

| Baseline feature | Portable v1 |
| --- | --- |
| Native discovery and filename identity | Shared strict loader, required unique `name`, `.agent.md` only |
| Optional description/tools and CSV tool form | Required description and YAML tool list |
| Broad aliases and delegation | Four capability aliases plus explicitly declared MCP tools only |
| Unknown fields/annotations | Rejected, not ignored |
| `prompt` in SDK objects | Not a file-format field; body supplies instructions |
| Models as preferences | Provider-qualified authoritative model, conflicts rejected |
| Skills | Explicit selected bundled skills extension |
| Approval | Required agent-authored `approval.default: allow` extension |
| Hosting targets, invocation controls, built-in MCP services | Unsupported |
| Repository/host configuration | Disabled; packaged configuration only |

TODO: revisit instruction composition and stronger control over baseline prompts.
TODO: consider explicit, separately specified ambient-configuration opt-in. Neither
TODO changes the v1 contract.
