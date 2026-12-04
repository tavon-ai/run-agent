# run-agent

**`.agent.md` + a Docker image = an executable agent.**

A small, forkable batch runner built on Microsoft Copilot SDK v2. Ship your
agent definitions in a custom image, or mount them into the same reusable image.
No Copilot CLI, Markdown parser, HTTP server, or custom agent loop is needed.

The included `reviewer` agent reviews code with read-only tools. The SDK discovers
the Markdown definition, selects it, and runs the conversation using its embedded
native runtime. The runner prints the final answer to stdout and errors to stderr;
failures exit nonzero. Each invocation creates a new session.

## Quick start

Requires Docker and a GitHub token with Copilot access. Set `COPILOT_GITHUB_TOKEN`
in your shell using your secret manager. Do not put it in a Dockerfile or commit it.

Build from source (works before the first image is published):

```sh
docker build -t run-agent .
docker run --rm --init -e COPILOT_GITHUB_TOKEN run-agent \
  reviewer 'Review this JavaScript function: function add(a,b){return a-b}'
```

Once published, use the prebuilt image instead:

```sh
docker run --rm --init -e COPILOT_GITHUB_TOKEN \
  ghcr.io/tavon-ai/run-agent:latest \
  reviewer 'Review this JavaScript function: function add(a,b){return a-b}'
```

**Publishing status:** this source includes a publishing workflow; it does not
imply the image is already available in a registry. See [Publishing](#publishing).
Use a version tag or digest rather than `latest` in production.

### Review a project

```sh
docker run --rm --init \
  --cap-drop=ALL --security-opt=no-new-privileges \
  -e COPILOT_GITHUB_TOKEN \
  -v "$PWD:/workspace:ro" \
  run-agent reviewer 'Review the project in /workspace'
```

The container runs as the non-root `node` user (UID 1000). Mounted files must be
readable by that user. `/workspace` is the default working directory. Use `-w`
if your project is mounted elsewhere. Mount only the files the agent needs;
mounting the entire home directory exposes secrets.

### Mount your own agent definitions

```sh
docker run --rm --init -e COPILOT_GITHUB_TOKEN \
  -v "$PWD/agents:/app/agents:ro" \
  -v "$PWD/project:/workspace:ro" \
  run-agent my-agent 'Review the project'
```

Mounting `/app/agents` replaces the bundled definitions. Pass the agent's
frontmatter `name` as the first argument and one quoted prompt as the second.

## Build your own image

### Option 1: Fork this repository

1. Adapt or add `agents/*.agent.md`.
2. Add any tools your agents need to the Dockerfile (the base includes Node and Git).
3. Run `docker build -t my-agent .`.
4. Run `docker run --rm --init -e COPILOT_GITHUB_TOKEN my-agent <name> '<prompt>'`.
5. Tag and push the image to your own registry.

The image includes `run.mjs`, agent definitions, dependency manifests, README,
and license. The full editable project, tests, and workflows live in this repo.

### Option 2: Extend the published image

See [`examples/custom-image`](examples/custom-image), which replaces the bundled
agents with a security reviewer and bundles a `dependency-review` skill with a
read-only Node.js script:

```sh
docker build -f examples/custom-image/Dockerfile -t my-security-agent .
docker run --rm --init -e COPILOT_GITHUB_TOKEN -e PERMISSIONS=all \
  -v "$PWD:/workspace:ro" \
  my-security-agent security-reviewer 'Review the project for security issues'
```

This option requires publishing the base image first. To try it locally, tag
your local build as `ghcr.io/tavon-ai/run-agent:latest` before building the example.
To install system tools in a derived Dockerfile, switch to `USER root`, install
them, then restore `USER node`.

### Example skill with a script

```text
examples/custom-image/
├── Dockerfile
├── agents/security-reviewer.agent.md
└── skills/dependency-review/
    ├── SKILL.md
    └── scripts/summarize.mjs
```

The custom Dockerfile copies skills to `/app/skills` and sets `SKILLS_DIR`.
The runner passes this directory to the SDK's `skills.directories`; the agent's
`skills: ["dependency-review"]` preloads the skill instructions. The skill tells
the agent how to run its bundled script against the project's `package.json`.
It reports lifecycle hooks and dependency pinning signals without executing
project code, installing packages, writing files, or calling the network.
These signals are not a vulnerability scan.

The example needs `PERMISSIONS=all` because invoking even a read-only script uses
the shell tool, which the default policy denies. This broadly approves runtime
permission requests, **not just this script**; use only with trusted workloads
and keep the project mount read-only. Agent instructions are not a security
boundary. Without this opt-in, the agent can inspect the manifest directly but
cannot run the script.

You can also run the script directly without a model or credentials:

```sh
node examples/custom-image/skills/dependency-review/scripts/summarize.mjs package.json
```

For local SDK runs, set `AGENTS_DIR=examples/custom-image/agents` and
`SKILLS_DIR=examples/custom-image/skills`. The bundled skill's command uses its
Docker path; when running outside Docker, adapt it to the local script path.

### Agent definition

```markdown
---
name: reviewer
description: Reviews source code
tools: ["view", "grep", "glob"]
---

You are a senior software engineer. Review the supplied code for bugs,
security vulnerabilities, and maintainability issues. Return actionable findings.
```

Discovery and parsing are delegated to the SDK; this repo does not implement a
second agent format. These examples use SDK runtime tool names (`view`, `grep`,
`glob`). GitHub's custom-agent reference also documents portable aliases such as
`read`, `search`, and `execute`; those aliases are valid, not incorrect tool
names. Omit the tool list only if the agent should have access to all session tools.

The profiles follow GitHub's YAML-frontmatter-plus-Markdown format, but the custom
image example additionally uses the SDK's `skills` frontmatter field to preload a
skill. That field is not listed in GitHub's cloud-agent configuration reference,
so the example targets this SDK container rather than claiming full portability
to GitHub.com or every IDE. Skill discovery paths and script paths are configured
for this container, not GitHub's hosted agent environment.

## Configuration

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `PROVIDER` | `copilot` | `copilot` or `anthropic` |
| `COPILOT_GITHUB_TOKEN` | — | Recommended GitHub token for Copilot authentication |
| `ANTHROPIC_API_KEY` | — | Anthropic API key when `PROVIDER=anthropic` |
| `AGENTS_DIR` | `/app/agents` in Docker | Directory containing agent definitions |
| `SKILLS_DIR` | unset | Optional directory containing skill bundles |
| `MODEL` | `auto` | Model identifier; an explicit Anthropic model ID is required for `PROVIDER=anthropic` |
| `PERMISSIONS` | `read-only` | Approve read permission requests only; `all` approves all requests |
| `TIMEOUT_MS` | `300000` | SDK response wait timeout in milliseconds |

`--help` prints usage without authentication. Relative `AGENTS_DIR` values resolve
against the working directory. The SDK also discovers `GH_TOKEN` and
`GITHUB_TOKEN` if forwarded to the container. A normal repository-scoped GitHub
Actions token is not automatically entitled to Copilot. Supported user token
options include OAuth user tokens and fine-grained PATs with the necessary
Copilot permissions; classic `ghp_` PATs are not supported by the current SDK.
A user Copilot subscription or an appropriately configured organization auth
setup is required for Copilot-backed inference.

For write-capable agents, explicitly opt in:

```sh
docker run --rm --init -e COPILOT_GITHUB_TOKEN -e PERMISSIONS=all \
  -v "$PWD/project:/workspace" \
  my-agent editor 'Implement the requested change'
```

The mounted directory must be writable by UID 1000. `all` is the SDK's
`approveAll` policy, including shell commands, writes, MCP, and network permission
requests. Use it only with trusted agents and workloads.

### Anthropic (bring your own API key)

For local npm commands, copy `.env.example` to `.env` and fill in
`ANTHROPIC_API_KEY` and a `MODEL` ID available to your Anthropic API account:

```sh
cp .env.example .env
# Edit .env privately, then:
npm start -- reviewer 'Review this function: function add(a,b){return a-b}'
```

`npm start` and `npm run test:e2e` automatically load `.env` using Node's built-in
loader; existing shell variables take precedence. `.env` is ignored by Git and
excluded from Docker builds. Do not commit credentials. Direct `node run.mjs`
and `docker run` commands do not automatically load this file.

Alternatively, set `ANTHROPIC_API_KEY` securely in your shell and choose a model ID. A Claude subscription/login token is not an API key;
API usage is billed separately. No GitHub token or Copilot subscription is needed
for this provider. Copilot inference is explicitly disabled in Anthropic mode.

```sh
export MODEL='<your-anthropic-model-id>'
docker run --rm --init \
  -e PROVIDER=anthropic -e ANTHROPIC_API_KEY -e MODEL \
  run-agent reviewer 'Review this function: function add(a,b){return a-b}'
```

Forward provider keys only at runtime, never during image build. Other BYOK
providers and organization server-to-server authentication are supported by the
SDK but are not exposed by this CLI.

## Security and operational limits

- `read-only` is a permission callback, **not an OS sandbox**. It approves read
  requests and denies other request kinds. Use explicit read-only tools and
  read-only mounts as additional controls. Reads can still expose credentials.
- Repository and host hooks are disabled by this runner. Only load trusted agent
  definitions: definitions can configure behavior beyond their prose prompt.
- Docker isolation is not a complete security boundary for hostile code. Never
  mount the Docker socket, host credentials, or privileged host paths. Do not use
  `--privileged`. Restrict outbound networking and resources at deployment time.
- Network access is required for inference. The token exists in the container's
  environment; untrusted tools may be able to access it.
- Sessions and runtime state may be written under the container user's home.
  `--rm` discards the container after execution; avoid persisting that home unless
  you intentionally want to retain potentially sensitive prompts and output.
- `TIMEOUT_MS` bounds the SDK wait, not the entire container lifecycle. Use your
  scheduler's job deadline / cancellation policy for a hard wall-clock limit.
  `--init` handles signal forwarding and child reaping.

## Development and verification

Requires Node.js 22.12+ (Docker uses Node 22).

```sh
npm ci
npm test
npm run test:smoke
npm start -- reviewer 'Review this function: function add(a,b){return a-b}'
```

Unit tests cover configuration, permissions, agent selection order, output, and
cleanup. The smoke test starts the **real embedded native runtime**, discovers
`agents/reviewer.agent.md`, selects `reviewer` via RPC, and checks the active agent.
It uses a dummy BYOK endpoint and sends no inference request, so no token or paid
model call is needed. CI also builds the container and runs this smoke test inside
it. A real authenticated prompt is a separate end-to-end check; it requires your
credentials and may incur usage charges.

### Authenticated Docker end-to-end test (opt-in)

Set `ANTHROPIC_API_KEY` and `MODEL` in your local `.env` (see `.env.example`),
or securely load them into the invoking process's environment, then run:

```sh
npm run test:e2e
```

This builds the image, runs the actual `reviewer` agent through Anthropic, and
asserts that its review corrects `a - b` to `a + b`. It makes a **billable API
request** and does not run as part of `npm test` or CI. The test passes the key
only at container runtime, imposes a three-minute container-command timeout, and
removes the container on completion/failure. It mounts no host project files.
The model response is probabilistic; the assertion checks the correction rather
than exact prose. Requires a running Docker daemon. Builds have a ten-minute
timeout. This covers inference and stdout, not agent tool use or skill loading.

Keep optional npm dependencies enabled: these contain the platform-specific native
runtime. `package-lock.json` and SDK version `2.0.6` are pinned for repeatable
installs; rebuild and test when upgrading.

## Publishing

GitHub source repository: `tavon-ai/run-agent`. The publish workflow targets
`ghcr.io/<owner>/<repo>` and builds Linux AMD64 and ARM64 images.

**Docker Hub namespaces cannot contain hyphens**, so `tavon-ai/run-agent` is not
a valid Docker Hub destination. `ghcr.io/tavon-ai/run-agent` preserves the desired
organization name. For Hub, choose a namespace you own, such as
`tavonai/run-agent`.

1. Push this source to GitHub under `tavon-ai/run-agent` with default branch `main`.
2. Ensure Actions may write packages. After the first push, make the GHCR package
   public if anonymous pulls should work.
3. Optional Docker Hub mirror: set repository variable `DOCKERHUB_IMAGE` to your
   full Hub repository (for example `tavonai/run-agent`), and secrets
   `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` to credentials with push access.
4. Push a release tag, e.g. `v0.1.0`, or run **Publish image** manually.

Release tags publish version, major/minor, commit, and `latest` tags. Manual runs
publish commit and `latest` tags. Images include provenance and an SBOM. The
workflow runs unit tests and the native-runtime discovery smoke test before
publishing. No registry credentials are stored in the repository.

You can also publish manually:

```sh
docker login ghcr.io
docker buildx build --platform linux/amd64,linux/arm64 \
  -t ghcr.io/tavon-ai/run-agent:0.1.0 \
  -t ghcr.io/tavon-ai/run-agent:latest --push .
```

Publishing requires registry access; preparing this repo alone does not publish
an image or create the remote source repository.

## Official SDK documentation

- [Customization discovery](https://github.com/microsoft/copilot-sdk/blob/main/docs/features/customization-locations.md)
- [Custom agents](https://github.com/microsoft/copilot-sdk/blob/main/docs/features/custom-agents.md)
- [Embedded runtime](https://github.com/microsoft/copilot-sdk/blob/main/docs/setup/in-process-runtime.md)
- [Authentication](https://github.com/microsoft/copilot-sdk/blob/main/docs/auth/authenticate.md)
- [BYOK](https://github.com/microsoft/copilot-sdk/blob/main/docs/auth/byok.md)

## License

MIT for this repository. Copilot SDK, its bundled runtime, and other dependencies
retain their own licenses and service terms; review them before redistribution.
