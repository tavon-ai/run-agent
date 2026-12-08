# Development

[Back to README](../README.md)

Requires Node.js 22.12+ and Docker for container tests.

## Install and test

```sh
npm ci
npm test
npm run test:integration
```

- `test`: unit tests and bundled-script tests; no model calls.
- `test:integration`: builds and launches the production container and a consumer
  image with agent/skill/MCP fixtures. Exercises the real CLI and HTTP service
  against local inference and MCP endpoints. Requires a running Docker daemon;
  no credentials or billable calls. See the
  [container compatibility contract](container-integration.md).
- `test:all`: unit and container integration tests.
- `test:e2e`: builds the base and reviewer images, then checks a CLI review,
  packaged dependency-review findings, and an HTTP review. **Makes billable Anthropic calls.**
  Deterministic integration tests separately verify actual bundled-script execution.

To run E2E, fill in `ANTHROPIC_API_KEY` and `MODEL` in a private `.env`:

```sh
cp .env.example .env
npm run test:e2e
```

To run the reviewer from source:

```sh
AGENTS_DIR=./examples/reviewer SKILLS_DIR=./examples/reviewer/skills \
  npm start -- reviewer 'Review: function add(a,b) { return a-b }'
```

## Build the runtime

```sh
docker build -t run-agent .
docker run --rm run-agent --help
RUN_AGENT_TEST_IMAGE=run-agent npm run test:integration
```

The base image contains no agent definitions or skills. E2E substitutes this
local base into the example Dockerfile so it tests the runtime under development.
CI runs unit and container integration tests; authenticated E2E is opt-in.
The previous direct-SDK smoke and SDK-event test entrypoints have been replaced
by production-entrypoint container checks. Container integration tests have no SDK-specific
failure baseline or TODO allowance. A failed product contract fails the suite.
Set `RUN_AGENT_TEST_IMAGE` to an existing local base image to run the same suite
against a replacement runtime without rebuilding the base.

## Release

Pushing `main` runs CI but does not publish an image. After CI passes, push a new,
unused version tag:

```sh
git tag v0.1.1
git push origin v0.1.1
```

The [publish workflow](../.github/workflows/publish.yml) publishes Linux AMD64/ARM64
images to `ghcr.io/tavon-ai/run-agent`. Do not move existing release tags. Update
the example and README image references after publishing a new base version.
