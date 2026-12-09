# HTTP reviewer

[Back to run-agent](../../README.md)

This example bundles the [reviewer](reviewer.agent.md), its
[dependency-review skill](skills/dependency-review), and a small HTTP server.
Each request runs a fresh agent session.

```text
CI job → POST /run → reviewer → JSON answer
```

## Run locally

From this directory:

```sh
docker build -t reviewer .
cp .env.example .env
```

Fill in your [provider credentials and model](../../docs/configuration.md), then start:

```sh
docker run --rm --init --env-file .env -p 8080:8080 reviewer
```

Call it from another terminal:

```sh
curl --fail-with-body http://localhost:8080/run \
  -H 'Content-Type: application/json' \
  -d '{"prompt":"Review: function add(a,b) { return a-b }"}'
```

Returns `{"answer":"…"}`. `GET /health` returns `{"status":"ok"}` without inference.
The caller waits for the full answer; there is no queue or stored conversation.
Bodies are limited to 1 MiB. Agent failures return HTTP 500. The endpoint has no authentication.

## Review project files

The manifest explicitly declares `execute` and `approval.default: allow`, so the
bundled manifest-summary script runs without prompts. Mount a Node.js project:

```sh
docker run --rm --init --env-file .env -p 8080:8080 \
  -v "$PWD/project:/workspace:ro" reviewer
```

Send `{"prompt":"Review the project in /workspace"}` to `/run`. Keep credentials
outside `project/`. The script parses the manifest; it does not install dependencies
or run lifecycle scripts. The SDK approval policy is not a sandbox: `execute`
can access any process-available files and networks. Scope mounts, credentials,
and network policy. See [configuration](../../docs/configuration.md) for approval settings.
Set `RUNTIME` to `claude` or `copilot`, unless the agent definition sets `runtime`;
the same manifest and bundles are used on both.

## Deploy remotely

Fly.io is one option. With its CLI authenticated, replace `reviewer-agent` below
with a globally unique name.

Build locally and push:

```sh
fly apps create reviewer-agent
fly auth docker
docker buildx build --platform linux/amd64 \
  -t registry.fly.io/reviewer-agent:v1 --push .
fly secrets import --app reviewer-agent < .env
```

Create your own local, Git-ignored `fly.toml`:

```toml
app = "reviewer-agent"

[env]
  TIMEOUT_MS = "60000"

[http_service]
  internal_port = 8080
  force_https = true
```

Deploy:

```sh
fly deploy --app reviewer-agent --image registry.fly.io/reviewer-agent:v1
```

## Call from CI

Fetch the base branch, then send the diff:

```sh
git diff origin/main...HEAD > changes.diff
jq -n --rawfile diff changes.diff \
  '{prompt: ("Review this diff:\n" + $diff)}' |
  curl --fail-with-body https://reviewer-agent.fly.dev/run \
    -H 'Content-Type: application/json' --data-binary @-
```

The service reviews what you send; it does not fetch the repository. Keep tasks
short enough for your HTTP timeout. Disconnecting does not cancel inference.
