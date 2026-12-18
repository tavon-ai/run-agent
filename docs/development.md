# Development

[Back to README](../README.md) · [Agent specification](agent-spec.md)

Requires Node.js 22.19+ and installed optional dependencies. Container tests also
require a running Docker daemon.

## Install and test

```sh
npm ci
npm test
npm run test:capabilities
npm run test:integration
# Or run all three suites:
npm run test:all
```

| Command | Scope | Requirements |
| --- | --- | --- |
| `test` | Unit, fixture, HTTP service, and bundled-script tests | No model calls |
| `test:capabilities` | Real installed SDKs against local Anthropic/MCP fixtures | `rg` and `fd` (or `fdfind`); no Docker, real credentials, or billable calls |
| `test:integration` | Production Docker CLI and reviewer HTTP entrypoints against local fixtures | Running Docker daemon; no billable calls |
| `test:all` | All three suites above | Native and container test requirements |
| `test:e2e` | CLI review, dependency-review findings, and HTTP review | Docker and **billable Anthropic inference** |

Native and container suites do not load `.env`. Missing Docker is a prerequisite
failure, not a skipped/passing test. CI runs unit, native, and container tests;
authenticated E2E is opt-in.

For E2E, copy `.env.example` to a private `.env` and set `ANTHROPIC_API_KEY` and
`MODEL`. Set `RUNTIME` explicitly to `copilot`, `claude`, `pi`, or `pi-durable`:

```sh
cp .env.example .env
npm run test:e2e
```

## Build the runtime

```sh
docker build -t run-agent .
docker run --rm run-agent --help
RUN_AGENT_TEST_IMAGE=run-agent npm run test:integration
```

The base image contains no agent definitions or skills. E2E builds a consumer
image using the local base. `RUN_AGENT_TEST_IMAGE` lets integration tests use an
existing image without rebuilding it; caller-owned images are never deleted.
Keep optional npm dependencies: they contain platform-specific SDK runtimes.

## Integration testing

Native tests call production loaders and adapters; container tests exercise the
production CLI and HTTP entrypoints. All runtimes receive the same portable
agent and skill artifacts. Invalid definitions use separate fixture directories
because the loader validates every agent in a directory.

Coverage includes manifest validation and configuration conflicts, instructions,
tool visibility and approval, selected skills and bundled scripts, MCP selection
and transports, configuration isolation, output/errors, cancellation, and cleanup.
See the [specification](agent-spec.md) for the contract rather than duplicating
its field-by-field requirements here.

Fixtures implement Anthropic metadata and JSON/streamed messages with scripted
tool responses, plus real stdio and HTTP/SSE MCP servers. Host fixture listeners
bind `0.0.0.0` on ephemeral ports for Docker access via `host.docker.internal`
(with Linux host-gateway mapping). Application HTTP ports bind only host loopback.
**Run on a trusted host:** fixture listeners have no authentication.

Test-owned resources use the `run-agent-integration-` prefix. Teardown removes
owned containers, images, servers, and temporary files even after setup failures;
CLI deadlines are followed by explicit container removal. Cleanup failures are
reported. Build caches are preserved and no Docker prune is performed. SIGKILL,
daemon failure, or escaped processes can still prevent cleanup.

## SDK findings

The recorded experiments used Copilot SDK **2.0.6**, Claude Agent SDK **0.3.337**,
MCP SDK **1.32.2**, and YAML **2.9.1**, on macOS arm64 with Node **26.13.0**.
Dependencies are pinned in `package-lock.json`. Reproduce native checks with
`npm run test:capabilities`; synthetic inference does not establish real-provider
compatibility or review quality.

Key findings that explain the adapter configuration:

- **Tool visibility and approval are separate.** Claude's `tools` controls exposed
  built-ins; `allowedTools` preapproves them. Both adapters use exact tool lists,
  selective approval, and PreToolUse backstops. Scripted undeclared shell calls
  produced no side effects on either runtime. Empty lists exposed no operational
  tools. Copilot read/search share a permission category, so native-name filtering
  preserves the distinction; MCP permission identities also need normalization.
- **Isolation needs explicit SDK settings.** Copilot empty mode requires private
  persistence and retains its instruction foundation. Claude's `settingSources: []`
  alone does not remove bundled skills/plugins: explicit disables, skill overrides,
  and `ENABLE_TOOL_SEARCH=false` are needed. Hostile workspace AGENTS.md/CLAUDE.md
  instructions were absent from fixture requests. This does not verify every
  managed or account-level policy.
- **Skill loading differs.** Copilot eagerly injects selected skill instructions;
  Claude loads a private plugin's namespaced skills through `Skill`. Neither
  declaration grants file or shell tools. Claude's preapproval can bypass
  `canUseTool`, making the hook backstop intentional despite its SDK warning.
- **Pi uses an isolated SDK session.** Pi SDK **1.10.0** uses explicit resources,
  in-memory sessions/settings, and an exact list of native tools plus selected MCP
  tool definitions. It does not load Pi's built-in MCP extension. Skills are
  preloaded and do not grant any additional tools.
- **Pi Durable is a one-shot adapter.** SDK **1.10.0** runs a `MemoryStorage`
  harness with a private registry around the same Pi tool implementations. Only
  model calls to selected tools are enabled. Cancellation aborts the conversation
  before closing the harness. Persistent state is tracked in the
  [recovery PRD](prd-pi-durable-recovery.md).
- **MCP connection lifecycle varies.** Copilot and Claude reconnect after
  preflight; both Pi runtimes reuse the validated client. Packaged servers must tolerate
  repeated initialization for portability.
- **Lifecycle has overhead.** Claude may query model metadata; a fixed session
  title avoids unrelated title-generation inference. Timeout tests verified that
  ordinary execution-tool child PIDs disappear after cleanup on all four runtimes; Claude
  cleanup can take roughly two seconds beyond the execution budget.

Upstream references: [Claude SDK](https://platform.claude.com/docs/en/agent-sdk/typescript),
[Copilot SDK](https://github.com/github/copilot-sdk), [Pi SDK](https://pi.dev/docs/latest/sdk),
and installed SDK type
metadata. [GitHub custom agents](https://docs.github.com/en/copilot/reference/custom-agents-configuration)
and [Agent Skills](https://agentskills.io/) inform conventions, not a promise of
complete native-format compatibility.

## Release checks

Before Pi was added, release verification passed for 29 unit tests, 26 native SDK tests on macOS
arm64, and 55 production container tests on each of Linux arm64 and amd64
(amd64 under Docker Desktop emulation), including non-root execution and mounts.
Live Anthropic E2E passed through Copilot, Claude, and Pi: CLI correction,
mounted-project dependency review, and HTTP review.

Verification limits to track in deployment and future releases:
- Deployment-level hostile settings/hooks/plugins, managed policy, and account
  connectors; workspace isolation tests alone do not cover these.
- Cancellation during inference waits, MCP startup and tool calls, SIGINT/SIGTERM,
  and local MCP descendant cleanup beyond ordinary execution-tool children.
- Real Copilot authentication, inference, and provider rejection messages; local
  tests use Anthropic inference through the Copilot SDK, not the Copilot service.
- Comparative review quality, instruction/skill adherence, latency, usage/cost,
  and cleanup beyond the live E2E smoke checks.

Block acceptance if a required capability or isolation control cannot be supplied.
Adapters fail on unexpected operational tools/skills/servers. These controls are
**not a security sandbox**; use platform isolation and hard deadlines.

## Publish a release

Pushing `main` runs CI but does not publish an image. After CI and release checks
pass, push a new, unused version tag:

```sh
git tag v<version>
git push origin v<version>
```

The [publish workflow](../.github/workflows/publish.yml) publishes Linux AMD64/ARM64
images to `ghcr.io/tavon-ai/run-agent`. Do not move existing release tags. Update
the example and README image references after publishing a new base version.
