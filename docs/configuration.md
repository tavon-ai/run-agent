# Configuration

[Back to README](../README.md) · [Agent specification](agent-spec.md)

An agent definition describes what the agent does. Configuration determines how
it runs: which SDK executes it, which provider and model it uses, and which
credentials it receives.

You can leave these execution choices to the deployment, or pin the runtime and
model in the agent definition. Credentials are always supplied at execution time.

## 1. Start with Copilot

For an agent that does not specify `runtime` or `model`, create a `.env` file:

```dotenv
RUNTIME=copilot
PROVIDER=copilot
MODEL=gpt-4.1
COPILOT_GITHUB_TOKEN=your-token
```

Run your packaged agent image with that configuration:

```sh
docker run --rm --init --env-file .env \
  reviewer reviewer 'Review: function add(a,b) { return a-b }'
```

Here, the first `reviewer` is the image name and the second is the agent name.
The CLI prints the final answer and exits.

Use a model available to your Copilot account. Copilot inference requires a
Copilot-entitled account and a suitable OAuth token or fine-grained PAT. Classic
`ghp_` PATs and Actions `GITHUB_TOKEN` are not suitable.

Docker's `--env-file` passes the values into the container. You can also supply
environment variables through your deployment platform, such as Kubernetes or CI.
The runner itself does not read `.env` files or stdin; locally, `npm start` and
`npm run test:e2e` load `.env` for you.

## 2. Optionally pin choices in the agent definition

Add either or both of these fields to the YAML frontmatter of your `.agent.md`:

```yaml
runtime: copilot
model: copilot/gpt-4.1
```

- **`runtime`** selects the SDK that executes the agent.
- **`model`** specifies the inference provider and model as `<provider>/<model-id>`.

With both fields set as above, your `.env` only needs the credential:

```dotenv
COPILOT_GITHUB_TOKEN=your-token
```

Both fields are optional and independent. For example, you can pin a model while
letting the deployment choose a compatible runtime, or pin the runtime while
letting the deployment choose the model.

### How values are resolved

**Environment variables fill gaps; they do not override the agent definition.**

| Setting | If present in the definition | If omitted |
| --- | --- | --- |
| `runtime` | Use it; `RUNTIME` must be unset or exactly match | `RUNTIME` is required; there is no default runtime |
| `model` | Use its provider and model ID; `PROVIDER` and `MODEL` must be unset or exactly match | Use `PROVIDER` and `MODEL`, with the defaults below |

A conflict is a configuration error, not an override. For example,
`model: copilot/gpt-4.1` conflicts with `MODEL=another-model`.

When `model` is omitted:

- Provider defaults to `copilot` for the Copilot runtime and `anthropic` for the
  Claude, Pi, and Pi Durable runtimes.
- Copilot inference defaults to `MODEL=auto` if no model is supplied.
- Anthropic inference requires an explicit model ID.

In the definition, model IDs must be provider-qualified, such as
`copilot/gpt-4.1`. In the environment, `MODEL` is the **unqualified** ID, such as
`gpt-4.1`, and `PROVIDER` is separate. `copilot/auto` is not supported in the
agent definition; `auto` is only an execution-time Copilot fallback.

## 3. Understand runtimes and providers

The **runtime** executes the agent's model/tool loop. The **provider** supplies
model inference. They are separate choices: a provider prefix in `model` does
not select the runtime.

The base image includes the Microsoft Copilot SDK, the Anthropic Claude Agent SDK,
and both Pi SDKs. Select `copilot`, `claude`, `pi`, or `pi-durable`; no separate
SDK or Pi CLI installation is needed in your agent image. Pi Durable uses the
same agent definitions and tools as Pi. It currently runs in memory and does not
resume after a restart; see the [recovery PRD](prd-pi-durable-recovery.md).

Supported combinations are:

| Runtime | Provider | Credential |
| --- | --- | --- |
| `copilot` | `copilot` | `COPILOT_GITHUB_TOKEN` |
| `copilot` | `anthropic` | `ANTHROPIC_API_KEY` (Copilot BYOK inference) |
| `claude` | `anthropic` | `ANTHROPIC_API_KEY` |
| `pi` | `anthropic` | `ANTHROPIC_API_KEY` |
| `pi-durable` | `anthropic` | `ANTHROPIC_API_KEY` |

Claude, Pi, and Pi Durable cannot use the Copilot provider. Incompatible combinations are
rejected before execution.

### Use Anthropic inference

For an agent that leaves runtime and model unspecified:

```dotenv
RUNTIME=claude
PROVIDER=anthropic
MODEL=claude-sonnet-4-5
ANTHROPIC_API_KEY=your-api-key
```

To use the same provider and model through Pi, Pi Durable, or Copilot, change
only `RUNTIME` to `pi`, `pi-durable`, or `copilot`. Keep `PROVIDER=anthropic`
explicit for Copilot.

Alternatively, pin these choices in the agent definition:

```yaml
runtime: claude
model: anthropic/claude-sonnet-4-5
```

Then supply only `ANTHROPIC_API_KEY` at execution time.

Anthropic inference requires an API key. Claude subscription credentials, OAuth,
Bedrock, Vertex, and Foundry are not supported authentication paths in this runner.
A Claude subscription does not cover API usage.

The runner has no model registry, model-ID translation, or fallback on provider
errors. Model IDs are passed unchanged; an unavailable model is a runtime failure.

### Use a custom Anthropic endpoint

For any runtime's Anthropic inference path, set `ANTHROPIC_BASE_URL` to a
trusted endpoint implementing the Anthropic API, including streaming messages.
The Claude runtime may also query model metadata at `/v1/models/<id>`.
Arbitrary gateways are not guaranteed compatible.

The URL must use HTTP(S) and must not contain embedded credentials, a query, or a
fragment. **Your API key is sent to this endpoint**, so use only trusted gateways.

## 4. Environment reference

### Runtime, inference, and credentials

| Variable | Default | Meaning |
| --- | --- | --- |
| `RUNTIME` | Agent's `runtime`; otherwise required | SDK execution engine; must match if set in the definition |
| `PROVIDER` | Agent model's provider; otherwise `copilot`/`anthropic` by runtime | Inference provider; must match if set through the definition's `model` |
| `MODEL` | Agent model's ID; otherwise `auto` for Copilot inference | Unqualified model ID; required for Anthropic when not set in the definition |
| `COPILOT_GITHUB_TOKEN` | — | Copilot inference credential |
| `ANTHROPIC_API_KEY` | — | Anthropic inference credential |
| `ANTHROPIC_BASE_URL` | `https://api.anthropic.com` | Compatible Anthropic endpoint |

### Execution limits

| Variable | Default | Meaning |
| --- | --- | --- |
| `TIMEOUT_MS` | `300000` | Positive integer execution budget in milliseconds, including SDK/MCP startup |
| `PERMISSIONS` | Unsupported | Any setting, even empty, is a configuration error; configure approval in the agent definition |

## 5. Permissions and isolation

Every agent must declare:

```yaml
approval:
  default: allow
```

This enables unattended execution of declared capabilities and selected MCP
tools. Unknown requests are denied without prompts. Interactive approval and
`ask` policies are not supported in this version.

This is **not a security sandbox**. In particular:

- `execute` can read and write files and use the network without any other alias.
- Skills do not restrict filesystem visibility.
- Local MCP servers inherit process credentials; remote MCP servers receive
  model-supplied data.
- Markdown instructions do not enforce containment.

Mount only necessary files, preferably read-only. Scope credentials and network
access, and use platform-level isolation and hard execution deadlines.

The runner disables workspace/host instructions, hooks, skills, agent and MCP
discovery, supplying only packaged configuration and private runtime state.
Explicitly reading a workspace file as task data is still possible. See the
[agent specification](agent-spec.md) for precise SDK controls and trust boundaries.

## 6. Output, timeouts, and shutdown

`run-agent <agent> <prompt>` prints only the nonempty final answer to stdout.
Diagnostics go to stderr.

| Exit code | Meaning |
| --- | --- |
| `0` | Success, or help output |
| `1` | Runtime/provider failure, timeout, cancellation, or incomplete output |
| `2` | Invalid invocation, configuration, or agent definition |
| `3` | Reserved for future suspended approval; never returned in v1 |

`TIMEOUT_MS` applies to all runtimes. It sets the execution budget, including
SDK/MCP startup, inference, and tool execution, and cancels the run when the
budget expires.
SIGINT and SIGTERM also cancel execution. During cleanup, the runner stops SDK
sessions or closes queries and removes per-run state. Cleanup can take additional
time beyond the execution budget.

SIGKILL, escaped or detached processes, and deployment crashes require platform
containment. Do not rely on SDK approval or the runner's timer as a process
sandbox. See [SDK findings](development.md#sdk-findings) and
[release checks](development.md#release-checks).

## 7. Container deployment details

Package the agent definitions, selected skill bundles, scripts, and all their
dependencies in your image. Never copy credentials into it.

The runner uses the non-root `node` user.

Use Docker's `--init` and a platform hard deadline for container-level process
cleanup.

When building the base image from source, keep optional npm dependencies. The
build checks Copilot's native module and Claude's executable. The image includes
`ripgrep` and `fd-find` for Pi and Pi Durable search tools. Linux `amd64` and `arm64` are the target architectures;
actual cross-architecture builds remain a release gate, not something inferred
from macOS tests. See [development](development.md) for build steps and
[integration testing](development.md#integration-testing) for verification details.
