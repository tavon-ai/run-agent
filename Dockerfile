FROM node:22-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
# Keep optional dependencies: they contain the platform-specific native runtime.
RUN npm ci --omit=dev && npm cache clean --force

COPY run.mjs ./
COPY agents ./agents
COPY scripts/smoke.mjs ./scripts/smoke.mjs
COPY README.md LICENSE ./

RUN mkdir /workspace && chown node:node /workspace
ENV NODE_ENV=production
USER node
WORKDIR /workspace
ENTRYPOINT ["node", "/app/run.mjs"]
CMD ["--help"]
