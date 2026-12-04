# HTTP reviewer example

[Back to run-agent](../../README.md)

One way to expose a packaged agent to remote callers: a small HTTP server that
accepts a task and returns the answer. The base runtime remains a CLI; this
example adds the HTTP interface.

```text
CI job → POST /run → reviewer agent → JSON response
```

## What's packaged

- [`reviewer.agent.md`](reviewer.agent.md): reviewer instructions and tools.
- [`skills/dependency-review`](skills/dependency-review): a skill and bundled
  manifest-summary script.
- [`server.mjs`](server.mjs): `POST /run` and `GET /health`. Each task uses a fresh
  SDK client/session, cleaned up after success or failure.
- [`Dockerfile`](Dockerfile): bundles these on top of the run-agent base image.

## Try it locally

From this directory:

```sh
docker build -t reviewer .
cp .env.example .env
```

Edit `.env` privately with your provider's credentials and model, then start the service:

```sh
docker run --rm --init --env-file .env -p 8080:8080 reviewer
```

In another terminal:

```sh
curl --fail-with-body http://localhost:8080/run \
  -H 'Content-Type: application/json' \
  -d '{"prompt":"Review: function add(a,b) { return a-b }"}'
```

The response is JSON:

```json
{"answer":"The function subtracts instead of adding. Return a + b."}
```

`GET /health` returns `{"status":"ok"}` without calling a model.
For project files and script execution, see [the skill example](../../docs/custom-images.md#dependency-review-skill).

## Run remotely

For example, on Fly.io with its CLI installed and authenticated. Run these from
this directory; replace `reviewer-agent` with a globally unique app name in both
the commands and `fly.toml`.

**1. Build and push the image**

```sh
fly apps create reviewer-agent
fly auth docker
docker buildx build --platform linux/amd64 \
  -t registry.fly.io/reviewer-agent:v1 --push .
```

**2. Set credentials and model**

```sh
fly secrets import --app reviewer-agent < .env
```

**3. Deploy the service**

Create a local `fly.toml` for your app, for example:

```toml
app = "reviewer-agent"

[env]
  TIMEOUT_MS = "60000"

[http_service]
  internal_port = 8080
  force_https = true
```

Then deploy:

```sh
fly deploy --app reviewer-agent --image registry.fly.io/reviewer-agent:v1
```

This exposes the HTTP service on port 8080. You can add a `/health` check and
adjust Machine settings in your own Fly configuration. `fly.toml` is local and
Git-ignored, not bundled with this example. Credentials are supplied separately;
no remote `.env` file or agent volume is needed.

## Call it from CI

With the base branch fetched in your CI checkout:

```sh
git diff origin/main...HEAD > changes.diff

jq -n --rawfile diff changes.diff \
  '{prompt: ("Review this diff:\n" + $diff)}' |
  curl --fail-with-body \
    https://reviewer-agent.fly.dev/run \
    -H 'Content-Type: application/json' \
    --data-binary @-
```

One request waits for one answer. No queue, database, or polling. Send the code or
diff in the prompt; the service does not fetch your repository automatically.
This simple example is for short reviews: the configuration above sets the agent timeout to 60 seconds,
and request bodies are limited to 1 MiB. Longer tasks need asynchronous job handling.

The endpoint has no authentication; add access control before exposing it beyond
a trusted environment. See [HTTP behavior and limits](../../docs/usage.md#http-interface).
