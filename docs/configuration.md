# Configuration

[Back to README](../README.md)

## Authentication

Keep credentials in a private `.env`, outside images and project mounts.
Pass it to Docker with `--env-file .env`.

### GitHub Copilot

```dotenv
PROVIDER=copilot
COPILOT_GITHUB_TOKEN=your-token
MODEL=your-copilot-model-id
```

Use a Copilot-entitled account and a supported OAuth token or fine-grained PAT.
Classic `ghp_` PATs and the GitHub Actions `GITHUB_TOKEN` are not suitable.
`MODEL=auto` lets Copilot choose the model; it does not pin a particular model.

### Anthropic

```dotenv
PROVIDER=anthropic
ANTHROPIC_API_KEY=your-api-key
MODEL=your-anthropic-model-id
```

Requires an API key and an explicit [model ID](https://platform.claude.com/docs/en/about-claude/models/overview).
No Copilot subscription is needed. A Claude subscription does not cover API usage.
For an Anthropic-compatible gateway or local endpoint, set `ANTHROPIC_BASE_URL`.
It must be an HTTP(S) URL without embedded credentials, query, or fragment.
The configured API key is sent to that endpoint, so only use trusted gateways.

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `PROVIDER` | `copilot` | `copilot` or `anthropic` |
| `COPILOT_GITHUB_TOKEN` | — | Copilot token |
| `ANTHROPIC_API_KEY` | — | Anthropic API key |
| `ANTHROPIC_BASE_URL` | `https://api.anthropic.com` | Anthropic-compatible API endpoint |
| `MODEL` | `auto` | Model ID; Anthropic requires an explicit ID |
| `AGENTS_DIR` | `/app/agents` in Docker | Agent definitions |
| `SKILLS_DIR` | `/app/skills` in Docker | Skill bundles |
| `PERMISSIONS` | `read-only` | `read-only` or `all` |
| `TIMEOUT_MS` | `300000` | SDK response wait timeout |

The skills-directory default applies to the next base-image release. With the
published `0.1.0`, set `SKILLS_DIR=/app/skills` explicitly in your `.env`.

Outside Docker, agents default to `agents/` beside `run.mjs`; skills have no default.
Relative overrides resolve against the working directory. `npm start` and
`npm run test:e2e` load `.env`; existing environment variables take precedence.

## Permissions

`read-only` approves SDK read requests and denies other request kinds. It is not
a sandbox. `PERMISSIONS=all` broadly approves operations, including shell commands
and writes; the bundled skill script needs this opt-in to execute.

Use trusted agents and workloads. Mount only needed files, preferably read-only,
and keep credentials outside those mounts. `TIMEOUT_MS` bounds the response wait,
not the entire job; use your execution platform for a hard deadline.
