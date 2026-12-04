# Build from the repository root:
# docker build -f examples/custom-image/Dockerfile -t my-agent .
# Replace latest with a released version or digest for reproducible builds.
ARG BASE_IMAGE=ghcr.io/tavon-ai/run-agent:latest
FROM ${BASE_IMAGE}
COPY examples/custom-image/agents /app/agents
COPY examples/custom-image/skills /app/skills
ENV SKILLS_DIR=/app/skills
