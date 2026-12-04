# Development, tests, and publishing

[Back to README](../README.md)

## Local development

Requires Node.js 22.12+; the image uses Node 22.

```sh
npm ci
npm test
npm run test:smoke
cp .env.example .env
# Fill in .env privately.
npm start -- reviewer 'Review this function: function add(a,b){return a-b}'
```

Keep optional npm dependencies enabled: they contain the platform-specific native
runtime. SDK version `2.0.6` and the lockfile are pinned. Rebuild and test upgrades.

## Tests

- `npm test`: configuration, permissions, SDK orchestration with a fake client,
  failure cleanup, HTTP routing/validation/error responses, and subprocess tests
  of the bundled dependency-review script. HTTP unit tests inject an executor and
  make no model requests.
- `npm run test:smoke`: creates a temporary test agent, starts the real embedded
  runtime, discovers and selects the fixture over RPC, and checks the active agent.
  The fixture is removed afterward; no example definitions are baked into the base image. Uses a dummy BYOK endpoint;
  makes no inference request and needs no credentials.
- `npm run test:e2e`: opt-in **billable Anthropic requests**. Loads
  `ANTHROPIC_API_KEY` and an explicit `MODEL` from `.env` or the environment,
  then builds the runtime and a derived image from `examples/reviewer`.
  It tests the bundled reviewer without an agent-definition volume:
  1. Reviews a buggy function and checks the correction `a + b`.
  2. Reviews a temporary Node.js manifest using the dependency-review skill.
     Real SDK events must show skill invocation, a shell call to the bundled
     `summarize.mjs`, and successful output containing the unique fixture name.
     The answer must report the lifecycle hook and unpinned dependency.
  3. Starts the packaged image with its default HTTP entrypoint, checks `/health`,
     and sends a real `POST /run`, asserting a JSON answer with the correction `a + b`.

The second case mounts only a generated fixture (read-only) and a test-only SDK
observer. It explicitly enables `PERMISSIONS=all` for shell execution; it does
not change the runner's default policy. The manifest is checked for changes.
No host project or `.env` is mounted. The CLI cases override the example's HTTP
entrypoint to exercise `/app/run.mjs`. The HTTP case publishes an ephemeral
loopback port. Credentials are forwarded only at runtime.
Containers and fixtures are removed after success or failure.

Build timeout: ten minutes per image; container-command timeouts: three minutes
for the simple review and four for the skill test. The HTTP response wait is
three minutes after the server becomes healthy. Assertions don't require exact
model prose. The E2E suite always selects Anthropic and is not part of CI.

CI runs tests, host smoke, a Docker build, `--help`, and smoke inside Docker.
The publishing workflow runs tests and host smoke before its multi-platform build;
it does not separately run the container smoke checks.

## Local image build

```sh
docker build -t run-agent .
docker run --rm run-agent --help
docker run --rm --entrypoint node run-agent /app/scripts/smoke.mjs
```

The Dockerfile retains npm tarballs in a persistent BuildKit cache and checks that
its native runtime is installed. Downloaded packages survive later build failures;
normal cache pruning can remove them. Cache mounts are local to the builder and
are not included in the shipped image. A fresh CI builder may need new downloads.

The image includes the runner, agents, dependency manifests, smoke script, README,
and license. Full documentation, tests, and workflows live in the source repo.

## Publishing

The public image is available at `ghcr.io/tavon-ai/run-agent`. The
[publish workflow](../.github/workflows/publish.yml) builds Linux AMD64 and ARM64
with provenance and an SBOM. A push to `main` runs CI but does not publish an image.

After CI passes, publish a new version by pushing a new release tag:

```sh
git tag v0.1.1
git push origin v0.1.1
```

Choose the next unused version; don't move existing release tags. Release tags
publish version, major/minor, commit, and `latest` tags. Manual **Publish image**
runs publish commit and `latest` tags. Authentication uses the workflow's automatic
`GITHUB_TOKEN` with `packages: write`; no registry secret is needed for GHCR.
Organization policy must permit Actions and package publishing. Package visibility
is separate from repository visibility; organization policy must allow public
packages for anonymous pulls.

For forks, the destination is `ghcr.io/<owner>/<repo>`.

Optional Docker Hub mirror: set repository variable `DOCKERHUB_IMAGE` to a full
repository you own, and secrets `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` with push
access. Docker Hub namespaces cannot contain hyphens; use a valid namespace such
as `tavonai`, not `tavon-ai`.

To publish manually, authenticate to the registry and run:

```sh
docker login ghcr.io
docker buildx build --platform linux/amd64,linux/arm64 \
  -t ghcr.io/tavon-ai/run-agent:0.1.1 \
  -t ghcr.io/tavon-ai/run-agent:latest --push .
```

Use a version or digest, rather than `latest`, for production deployments.
