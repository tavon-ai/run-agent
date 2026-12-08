# Container integration and runtime compatibility

[Back to development](development.md)

These tests exercise **our packaged runner**, not an SDK's public API:

```text
container test → production Docker ENTRYPOINT → run.mjs → installed SDK
                  or packaged reviewer HTTP service       ↓
                                             local inference / MCP fixtures
```

The tests never import an SDK, call session/discovery APIs, or install test
adapters inside the application. A replacement SDK must be wired into the
production runner and image; the same black-box scenarios then test that image.

## Run

Requires Node.js 22.12+, installed dependencies, and a running Docker daemon.

```sh
npm test                    # fast unit, HTTP-handler and fixture tests
npm run test:integration     # build images and exercise CLI + HTTP containers
npm run test:all             # unit + container integration

# Test an existing base image, including a future alternative SDK integration:
RUN_AGENT_TEST_IMAGE=my-runner:candidate npm run test:integration

# Select a subset (image setup still runs):
node --test --test-name-pattern='^MCP:' integration/container.test.mjs
```

`RUN_AGENT_TEST_IMAGE` must implement the documented image layout, CLI, environment
configuration, and bundled reviewer integration. It is not a test adapter. Images
must be available to the local Docker engine. CI builds the production image once
and supplies it to the suite. Release checks also run container integration.

No `.env` is loaded and no real credentials or billable model calls are used.
The runner's supported `ANTHROPIC_BASE_URL` setting points to a deterministic local
Anthropic-compatible endpoint. The fixture accepts both JSON and streaming
responses, records actual requests, and scripts tool calls. MCP fixtures use real
stdio processes inside the container and HTTP/SSE servers outside it.

Host fixture servers bind ephemeral ports on `0.0.0.0` so Linux Docker and Docker
Desktop containers can reach them using `host.docker.internal`; Linux gets the
`host-gateway` mapping explicitly. HTTP application ports are published only on
host loopback. Run this suite on a trusted development/CI host: the fixture
listeners have no authentication and this is not a network sandbox. All credentials
and fixture data are synthetic.

## Supported behavior under test

| Area | Observable contract |
| --- | --- |
| Base packaging | Default/help invocation succeeds without inference; base agent/skill directories are empty |
| Consumer packaging | Baked agent files, skill bundles, scripts, and reviewer HTTP service work on the production base |
| Discovery and identity | Optional display name, filename fallback, `.md` / `.agent.md`, and `AGENTS_DIR` override reach the CLI |
| Instructions | Agent Markdown, Unicode, and caller prompt reach the provider intact |
| Provider configuration | Explicit endpoint and `MODEL` are used; a matching authored `model` is accepted |
| Tool selection | Omitted/wildcard lists, empty/unknown workspace-tool lists, CSV/YAML-array forms, supported aliases, and MCP namespaces affect exposed capabilities |
| Permission enforcement | Default policy allows real reads and denies shell/write/MCP calls; `PERMISSIONS=all` permits observable file and tool side effects |
| Invocation controls | `disable-model-invocation`, retired `infer`, and their precedence affect model-visible delegation; `user-invocable: false` remains programmatically callable through our CLI |
| Annotations | `metadata`, IDE `argument-hint`, and `handoffs` do not become model instructions |
| Skills | Packaged skills are discovered, loaded, and the real dependency-review script executes without running project lifecycle scripts |
| MCP | Local/stdio commands, arguments and environment; remote HTTP/SSE URLs and headers; specific-tool/server-wildcard filtering; environment substitution; actual tool results |
| CLI failures | Invalid arguments, unknown agents, and missing provider credentials exit nonzero without inference |
| HTTP integration | Health, sequential reviews, fixed-agent request isolation, invalid/oversized requests, sanitized provider errors, and continued health after failure |

These are product contracts, not assertions about SDK-internal metadata shapes,
registry methods, or parser implementation. Tests check the inference boundary,
stdout/stderr/exit codes, real HTTP responses, and mounted-workspace side effects.
The scripted model is not used to evaluate a real model's reasoning quality; the
existing opt-in `test:e2e` remains useful for real-provider validation.

### Agent-definition support boundaries

The [GitHub configuration reference](https://docs.github.com/en/copilot/reference/custom-agents-configuration)
is broader than this standalone runner. This suite **does not claim full GitHub
custom-agent conformance**. In particular:

- `description` is passed as authored. Purpose-based automatic routing is model
  behavior, not something our deterministic fixture certifies.
- `target` filtering, the 30,000-character prompt limit, GitHub-source deduplication,
  organization/enterprise precedence, and Git-SHA pinning are not currently
  enforced by our integration.
- `MODEL` selects and registers the provider model. Arbitrary differing model
  preferences authored in an agent file are not currently guaranteed to override
  it. The suite does not bless ignored preferences as correct behavior.
- `user-invocable` is not a CLI access-control boundary: our CLI is programmatic
  selection. A user-picker UI would need its own eligibility enforcement.
- Metadata has no public retrieval API in this runner. We test noninterference,
  not metadata reflection through an SDK API. IDE handoff/argument UI is not hosted.
- Empty/unrecognized tool lists remove workspace/execution/MCP capabilities, but
  the current runtime may still expose internal bookkeeping tools such as `sql`
  and skill-discovery tools. This is not a promise of an entirely empty tool set.
- The suite covers supported Unix aliases, including narrower `Grep` and `Glob`
  capabilities. It does not claim `powershell` availability or equivalence of all
  product-specific web/todo aliases on this platform.
- MCP environment/default substitution and header substitution are exercised.
  GitHub Actions-style `${{ secrets.NAME }}` / `${{ vars.NAME }}` resolution,
  organization/repository secret retrieval, and complete URL-template expansion
  are not implemented or guaranteed by this runner.
- GitHub's built-in `github`/`playwright` services, their credentials/restrictions,
  repository MCP settings, and associated merge order are host responsibilities,
  not services supplied by this image.

Unsupported requirements are documented here rather than hidden behind
SDK-version-specific expected-failure baselines. There are **no TODO or known
failure allowances** in the container suite. Expanding our supported contract
means adding a container scenario and implementing the production integration
needed to make it pass.

## Cleanup and failure handling

Every run uses uniquely named images, containers, and temporary build/workspace
directories. CLI subprocess deadlines are followed by explicit container removal;
HTTP containers are removed in test cleanup. Suite cleanup removes owned images,
servers, and temporary directories even after setup/assertion failures. A supplied
`RUN_AGENT_TEST_IMAGE` is never removed. Build cache is left alone; no global Docker
prune is performed. Cleanup failures are reported rather than silently ignored.

Docker absence is a prerequisite failure, not a skipped/passing integration run.
A forced process kill or Docker daemon failure can prevent cleanup; resource names
start with `run-agent-integration-` for targeted recovery. Do not delete unrelated
images or containers.
