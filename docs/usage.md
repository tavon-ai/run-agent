# Running agents

[Back to README](../README.md)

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

Mounting `/app/agents` replaces the bundled definitions. To try the bundled
`reviewer`, omit the agent mount entirely.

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

No `-it`, `--privileged`, custom entrypoint, or published port is needed.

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

Secret import is **not** image deployment or task execution. This runner is a
batch process: it exits after one answer and doesn't serve HTTP. When configuring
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
