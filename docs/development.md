# Development

[Back to README](../README.md)

Requires Node.js 22.12+ and Docker for container tests.

## Install and test

```sh
npm ci
npm test
npm run test:smoke
```

- `test`: unit tests and bundled-script tests; no model calls.
- `test:smoke`: discovers and selects a temporary agent in the real runtime;
  no credentials or model calls.
- `test:e2e`: builds the base and reviewer images, then checks a CLI review,
  actual skill-script execution, and an HTTP review. **Makes billable Anthropic calls.**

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
docker run --rm --init --entrypoint node \
  --mount "type=bind,source=$PWD/scripts/smoke.mjs,target=/app/scripts/smoke.mjs,readonly" \
  run-agent /app/scripts/smoke.mjs
```

The smoke test is mounted read-only for testing, not shipped in the image.
The base image contains no agent definitions or skills. E2E substitutes this
local base into the example Dockerfile so it tests the runtime under development.
CI runs unit and smoke tests, including container smoke; authenticated E2E is opt-in.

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
