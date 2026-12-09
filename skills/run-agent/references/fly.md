# Deploy to Fly.io

Read after the shared workflow in `../SKILL.md`. This target follows the run-agent hello-world example: a token-protected HTTP service that runs one fresh agent session per request. It is not a webhook integration or a persistent conversation service.

## Prerequisites and decisions

Check `fly version`, authentication (`fly auth whoami`), and Docker availability for local testing. Ask the user to install/authenticate missing tools; never request credentials in chat.

Confirm the app name, organization, region, and permission to provision billable resources. Inspect any existing `fly.toml` and app before making changes. Never reuse the example's app identity or guess an organization.

## Package the HTTP service

Copy `../assets/server.mjs` (relative to this reference) into the user's build context as `server.mjs`. It imports `/app/run.mjs` when installed at `/app/service/server.mjs`. It requires `AGENT_NAME` and `API_TOKEN`, listens on `0.0.0.0:8080`, and exposes:

- `GET /health`: unauthenticated liveness, not an inference test.
- `POST /run`: `Authorization: Bearer <API_TOKEN>`, JSON `{"message":"..."}`; returns `{"answer":"..."}`.
- A 64 KiB request-body limit and generic failure responses that do not expose provider errors.

Adapt the shared Dockerfile:

```dockerfile
FROM ghcr.io/tavon-ai/run-agent:latest
COPY my-agent.agent.md /app/agents/my-agent.agent.md
# COPY skills /app/skills
COPY server.mjs /app/service/server.mjs
ENV PORT=8080
ENV AGENT_NAME=my-agent
EXPOSE 8080
ENTRYPOINT ["node", "/app/service/server.mjs"]
CMD []
```

Substitute actual source file and frontmatter name. Include selected dependencies. Keep secrets out of ENV instructions. Allowlist build inputs in `.dockerignore`, for example:

```text
*
!Dockerfile
!my-agent.agent.md
!server.mjs
# Add these only when packaging skills:
# !skills/
# !skills/**
```

Create `.env.example` containing `API_TOKEN=replace-with-random-token` plus the required provider credential placeholder and any unpinned execution settings. Have the user generate a private token locally (`openssl rand -hex 32`) and enter it into a gitignored `.env`; do not capture its value in chat or tool output.

Build and run locally, binding only loopback:

```sh
docker build -t my-agent .
docker run --rm --init --env-file .env -p 127.0.0.1:8080:8080 my-agent
```

Use a separate terminal to check health, unauthorized access (expect 401), and an authenticated representative request. Obtain permission for inference costs and side effects. Load API_TOKEN privately into the local shell; do not echo it or enable shell tracing. Do not source arbitrary project `.env` files as executable shell code.

## Configure the app

Use `fly launch --no-deploy` from the generated build context; select the confirmed app name, organization, and region. Review its output and resulting `fly.toml` before proceeding. Do not overwrite an existing deployment config wholesale.

Ensure these settings are present, substituting the chosen app and region:

```toml
app = "chosen-app-name"
primary_region = "chosen-region"

[build]
  dockerfile = "Dockerfile"

[http_service]
  internal_port = 8080
  force_https = true
  auto_stop_machines = "stop"
  auto_start_machines = true
  min_machines_running = 0

[[http_service.checks]]
  interval = "30s"
  timeout = "5s"
  grace_period = "15s"
  method = "GET"
  path = "/health"

[[vm]]
  memory = "1gb"
  cpu_kind = "shared"
  cpus = 1
```

One shared CPU and 1 GiB match the hello-world starting point, not a capacity guarantee. Scale-to-zero means cold starts. The example server has no queue, rate limiting, or concurrency isolation; do not present it as suitable for untrusted public traffic or concurrent agents modifying shared files. Explain these limits for the user's workload and recommend external limits or further service hardening as needed.

## Import secrets and deploy

Confirm the target app before mutations. Have the user run the secret import locally if the assistant cannot safely supply credentials without exposing them:

```sh
fly secrets import --app chosen-app-name < .env
fly deploy --app chosen-app-name --ha=false
```

The `.env` must contain only intended application settings and secrets, not unrelated project credentials. `--ha=false` follows the single-machine example; confirm resulting machine count and costs rather than promising free operation. If Fly's remote builder builds the image, report that rather than claiming the locally tested image digest was deployed.

## Verify and hand off

```sh
fly status --app chosen-app-name
curl --fail-with-body https://chosen-app-name.fly.dev/health
```

Verify unauthenticated `/run` is rejected. Then, with the token loaded privately into the user's shell:

```sh
curl --fail-with-body https://chosen-app-name.fly.dev/run \
  -H "Authorization: Bearer $API_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"message":"A safe representative test prompt"}'
```

Do not put a real token in saved commands, logs, or the final answer. Health alone does not establish that inference works. Diagnose with `fly logs --app chosen-app-name`, redacting sensitive data before sharing. Check startup settings, secrets, model access, and memory if requests fail.

Handoff commands:

- Update: `fly deploy --app chosen-app-name --ha=false`.
- Logs: `fly logs --app chosen-app-name`.
- Status: `fly status --app chosen-app-name`.
- Cleanup (destructive; user must explicitly request/confirm): `fly apps destroy chosen-app-name`.

Do not run cleanup as part of successful deployment.
