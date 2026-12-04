# Custom agent images

[Back to README](../README.md)

Start with [`examples/reviewer`](../examples/reviewer). It contains a single
`reviewer.agent.md`, a dependency-review skill, a Dockerfile, and a credentials template:

```sh
cd examples/reviewer
docker build -t reviewer .
```

The Dockerfile copies the agent and its skill into the runtime image. Other files in the
example directory, including `.env`, are still sent in the build context. Keep
credentials outside that directory when using a remote builder.

## Use your own definition

Edit `reviewer.agent.md`, then rebuild. If you rename the file, update the
Dockerfile's `COPY` instruction. If you change the frontmatter `name`, pass that
name when running the image:

```sh
docker run --rm --env-file .env reviewer your-agent-name 'Your task'
```

The base image includes a `reviewer` definition. Copying a file with the same name
replaces it; copying files with other names leaves the bundled reviewer in place.
Mounting a directory at `/app/agents`, by contrast, hides all bundled definitions.

## Dependency-review skill

The example bundles `skills/dependency-review/SKILL.md` and its
`scripts/summarize.mjs`. The agent preloads the skill using
`skills: ["dependency-review"]`; the Dockerfile sets `SKILLS_DIR=/app/skills`.
This frontmatter field targets the SDK runtime, not every Copilot environment.

To review a Node.js project with script execution, mount its files and opt into
shell permissions:

```sh
docker run --rm --env-file .env -e PERMISSIONS=all \
  -v "$PWD/project:/workspace:ro" \
  reviewer reviewer 'Review the project in /workspace'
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
