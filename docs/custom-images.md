# Custom agent images

[Back to README](../README.md)

Start with [`examples/reviewer`](../examples/reviewer). It contains a single
`reviewer.agent.md`, a dependency-review skill, an HTTP server, a Dockerfile,
and a credentials template:

```sh
cd examples/reviewer
docker build -t reviewer .
```

The Dockerfile copies the agent and its skill into the runtime image. Other files in the
example directory, including `.env`, are still sent in the build context. Keep
credentials outside that directory when using a remote builder.

## Use your own definition

Edit `reviewer.agent.md`, then rebuild. If you rename the file, update the
Dockerfile's `COPY` instruction. If you change the frontmatter `name`, update the
fixed `reviewer` name in `server.mjs` as well. The HTTP caller supplies only the
prompt, not the agent name.

The server imports `/app/run.mjs` from the base image; its installed location
`/app/examples/reviewer/server.mjs` keeps the same relative import as the source
checkout. It creates a new SDK client per request and delegates session lifecycle
to the runner. To build a CLI-only image instead, omit `server.mjs`, `EXPOSE`,
`ENTRYPOINT`, and `CMD` from the example Dockerfile.

The base image contains the runtime, not agent definitions or skills. Derived
images add their own files under `/app/agents` and optionally `/app/skills`.
Mounting a directory at `/app/agents` hides any definitions in the derived image.

## Dependency-review skill

The example bundles `skills/dependency-review/SKILL.md` and its
`scripts/summarize.mjs`. The agent preloads the skill using
`skills: ["dependency-review"]`. The base image sets `SKILLS_DIR=/app/skills`,
so derived images only need to copy their skill bundles there. Override
`SKILLS_DIR` at runtime if you use another location.
This frontmatter field targets the SDK runtime, not every Copilot environment.

To review a Node.js project with script execution, mount its files and opt into
shell permissions:

```sh
docker run --rm --init --env-file .env -e PERMISSIONS=all \
  -v "$PWD/project:/workspace:ro" -p 8080:8080 reviewer
```

Then submit a task from another terminal:

```sh
curl --fail-with-body http://localhost:8080/run \
  -H 'Content-Type: application/json' \
  -d '{"prompt":"Review the project in /workspace"}'
```

Keep credentials outside `project/`. The script parses the manifest without
installing dependencies or executing lifecycle scripts. Its output provides
review signals, not a vulnerability scan. `PERMISSIONS=all` broadly approves
runtime permission requests, not only this script; use only with trusted workloads.
Without it, the skill falls back to reading the manifest directly.

Run the script independently from the repository root, without credentials:

```sh
node examples/reviewer/skills/dependency-review/scripts/summarize.mjs package.json
```

## Additional dependencies

The image includes Node, Git, and the Copilot SDK runtime. For additional system
tools, switch to `USER root`, install them, then restore `USER node`.

Skills can be bundled separately and discovered using `SKILLS_DIR`; see
[configuration](configuration.md) and the SDK references there. Tool availability
doesn't override the runner's default read-only permission policy. Shell and
write operations require explicit opt-in; see [permissions](usage.md#write-or-shell-capable-agents).

## Distribute your image

Tag and push the image to a registry you own. Use a version or digest for
reproducible deployments, and supply credentials at runtime—not in the image.
See [remote execution](usage.md#remote-execution).
