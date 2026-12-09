FROM ghcr.io/tavon-ai/run-agent:latest
COPY hello.agent.md /app/agents/hello.agent.md
COPY server.mjs /app/examples/hello-world/server.mjs
ENV PORT=8080
EXPOSE 8080
ENTRYPOINT ["node", "/app/examples/hello-world/server.mjs"]
CMD []
