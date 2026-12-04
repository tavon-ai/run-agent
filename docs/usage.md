# Running agents

[Back to README](../README.md)

The base runtime contains no agent definitions or skills. It runs one supplied
agent task per CLI invocation. Applications can wrap
it in other interfaces; the [HTTP reviewer](../examples/reviewer/README.md) is one
such example. Its HTTP behavior is documented below alongside CLI usage.

## HTTP interface

The reviewer example image starts an HTTP server on `PORT` (default `8080`).

| Endpoint | Result |
| --- | --- |
| `GET /health` | `200 {"status":"ok"}`; no inference request. |
| `POST /run` | Accepts `{"prompt":"…"}` and returns `200 {"answer":"…"}`. |

Every request selects the bundled `reviewer` in a fresh SDK client/session, which
is stopped after the answer or an error. Requests do not share conversation history.
The agent name is fixed, not selected by the caller.

Malformed JSON or a missing/blank prompt returns `400`. Bodies over 1 MiB return
`413`; agent failures return `500` with a generic error. Health reports that the
HTTP process is running, not that provider credentials or inference are working.

The caller waits for the full answer. `TIMEOUT_MS` controls the SDK's response
wait (default five minutes; the illustrative Fly configuration uses one minute). Proxy/client
timeouts must accommodate the task plus session setup. A disconnected caller does
not cancel inference. For long-running work, use an asynchronous job design instead.
There is no authentication, queue, persistence, or repository checkout in this example.

## CLI execution

The base image remains a one-task CLI. To run the HTTP example image as a CLI,
override its entrypoint:

```sh
docker run --rm --init --env-file .env --entrypoint node \
  reviewer /app/run.mjs reviewer 'Review: function add(a,b) { return a-b }'
```

For your own CLI-only image, omit the server from its Dockerfile and inherit the
base image's entrypoint. The following project-mount examples assume such a CLI image.

## Review a project

With your agent bundled in `my-agent`, mount only the files it needs to review.
Keep credentials outside the `project/` directory:

```sh
docker run --rm --init --env-file .env \
  -v "$PWD/project:/workspace:ro" \
  my-agent reviewer 'Review the project in /workspace'
```

The agent definition needs no volume. Task inputs, such as project files, still
need to be supplied separately.

## Mount definitions for local development

To edit agent definitions without rebuilding, mount them into the base image.
For example, with `agents/`, `project/`, and a private `.env` in the current directory:

```sh
docker run --rm --init --env-file .env \
  -v "$PWD/agents:/app/agents:ro" \
  -v "$PWD/project:/workspace:ro" \
  ghcr.io/tavon-ai/run-agent:0.1.0 \
  reviewer 'Review the project in /workspace'
```

`/workspace` is the container's default working directory. Mount only the files
needed for the task; keep credentials, including `.env`, outside the project mount.
The container runs as `node` (UID 1000), so mounted files must be readable by that
user. Use Docker's `-w` only if you need a different working directory.

The base image needs your definitions supplied by a mount or a derived image.
Mounting `/app/agents` on a derived image hides any definitions already there.

## Which flags are necessary?

The runner itself takes just two arguments: an agent name and a quoted prompt.
A packaged agent needs no definition mount.
The other flags configure Docker:

| Flag | Why use it? |
| --- | --- |
| `--env-file .env` | Pass credentials/configuration at runtime. Alternatively use `-e VARIABLE` to forward selected shell variables. |
| `-v …:/app/agents:ro` | Supply your own definitions without building an image. `:ro` prevents container writes to that mount. |
| `-v …:/workspace:ro` | Needed only when the agent should read local project files. |
| `--rm` | Not required for inference; removes the container and its runtime state afterward. |
| `--init` | Recommended for jobs: forwards signals and reaps child processes. Not required for the basic example. |

For the base CLI image, no `-it`, `--privileged`, custom entrypoint, or published
port is needed. The HTTP example publishes port 8080 instead of taking CLI arguments.

Additional hardening, when appropriate:

```sh
--cap-drop=ALL --security-opt=no-new-privileges
```

These aren't needed to demonstrate the runner, but neither are the default
permissions a security boundary. See [security](security.md).

## Remote execution

Push your packaged image to a registry reachable by your execution platform.
Supply model credentials and configuration as runtime environment variables,
using that platform's secret manager. Never bake them into the image.

### Fly.io secrets

With the Fly CLI installed and authenticated, create an app (choose a globally
unique name), then import your private `.env` values:

```sh
fly apps create your-agent-app
fly secrets import --app your-agent-app < .env
```

Skip app creation if it already exists. The import reads `NAME=VALUE` lines from
stdin and stores app-scoped secrets. Fly injects them into Machines as environment
variables; no remote `.env` file is needed. This also stores non-secret settings
such as `MODEL` and `PROVIDER`, which is fine for a minimal setup. Import only the
values you intend to give this app, not an unrelated application's `.env`.

Secret import is **not** image deployment or task execution. For the HTTP example,
create your own local `fly.toml` and use `fly deploy --image …` as shown in the
[example guide](../examples/reviewer/README.md#run-remotely).
The service exposes `/health` if you want to configure health checks.

For a CLI-only image, the runner is a batch process: it exits after one answer.
When configuring
a [one-off Fly Machine](https://fly.io/docs/machines/flyctl/fly-machine-run/),
use your published image, preserve its entrypoint, and pass the agent name and
prompt as command arguments. Set the restart policy to `no` to avoid repeating
billable calls. No HTTP service or agent volume is needed. Read stdout through
Fly logs, and remove the Machine when finished.

Updating secrets can update/restart existing Fly Launch-managed Machines; plan
credential rotation accordingly. See Fly's
[secret import reference](https://fly.io/docs/flyctl/cmd/fly_secrets_import).

## Write or shell-capable agents

The default permission callback approves reads and denies other request kinds.
A tool list enables tools for an agent; it does not override this permission policy.
For a trusted agent that needs writes or shell commands, add:

```sh
-e PERMISSIONS=all
```

For writes, also remove `:ro` from the project mount and ensure UID 1000 can write
the files. `all` is the SDK's broad `approveAll` policy: it approves shell, writes,
MCP, network, and other permission requests, not just the operation you intended.
Use only with trusted agents and workloads.

## Definition compatibility

The SDK discovers and parses the `.agent.md` files; the runner doesn't implement
a separate agent format. The examples use runtime tool names `view`, `grep`, and
`glob`. GitHub also documents portable aliases such as `read`, `search`, and
`execute`; these are valid aliases. Omitting the tool list exposes all session
tools, subject to permissions.

An agent file is not a full export of its original environment. Tools installed on
your workstation, IDE extensions, credentials, MCP servers, skills, and GitHub
hosted services aren't automatically bundled. The image includes Node, Git, and
the SDK runtime. Repository and host hooks are disabled.

For extra dependencies and skills, see [custom images](custom-images.md).
