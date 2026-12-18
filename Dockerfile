# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates ripgrep fd-find \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
# Keep optional dependencies: they contain the platform-specific native runtime.
# Persist downloaded tarballs even if a later build step fails. Do not clean this cache.
RUN --mount=type=cache,id=run-agent-npm,target=/root/.npm,sharing=locked \
    npm ci --omit=dev --no-audit --no-fund --loglevel=http \
      --fetch-retries=1 --fetch-timeout=600000 \
    && node -e 'const p = `${process.platform}-${process.arch}`; const fs = require("node:fs"); fs.accessSync(`node_modules/@microsoft/copilot-sdk-${p}/prebuilds/${p}/runtime.node`); fs.accessSync(`node_modules/@anthropic-ai/claude-agent-sdk-${p}/claude`, fs.constants.X_OK)'

COPY run.mjs agent.mjs ./
COPY runtimes ./runtimes
COPY README.md LICENSE ./

RUN mkdir /workspace /app/agents /app/skills /var/lib/run-agent && chown node:node /workspace /var/lib/run-agent
ENV NODE_ENV=production
USER node
WORKDIR /workspace
ENTRYPOINT ["node", "/app/run.mjs"]
CMD ["--help"]
