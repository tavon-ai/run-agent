FROM ghcr.io/tavon-ai/run-agent:0.1.0
COPY reviewer.agent.md /app/agents/reviewer.agent.md
COPY skills /app/skills
COPY server.mjs /app/examples/reviewer/server.mjs
ENV PORT=8080
EXPOSE 8080
ENTRYPOINT ["node", "/app/examples/reviewer/server.mjs"]
CMD []
