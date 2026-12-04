# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
# Keep optional dependencies: they contain the platform-specific native runtime.
# Persist downloaded tarballs even if a later build step fails. Do not clean this cache.
RUN --mount=type=cache,id=run-agent-npm,target=/root/.npm,sharing=locked \
    npm ci --omit=dev --no-audit --no-fund --loglevel=http \
      --fetch-retries=1 --fetch-timeout=600000 \
    && node -e 'const p = `${process.platform}-${process.arch}`; require("node:fs").accessSync(`node_modules/@microsoft/copilot-sdk-${p}/prebuilds/${p}/runtime.node`)'

COPY run.mjs ./
COPY examples/reviewer/reviewer.agent.md ./agents/reviewer.agent.md
COPY examples/reviewer/skills ./skills
COPY scripts/smoke.mjs ./scripts/smoke.mjs
COPY README.md LICENSE ./

RUN mkdir /workspace && chown node:node /workspace
ENV NODE_ENV=production AGENTS_DIR=/app/agents SKILLS_DIR=/app/skills
USER node
WORKDIR /workspace
ENTRYPOINT ["node", "/app/run.mjs"]
CMD ["--help"]
