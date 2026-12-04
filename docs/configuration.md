# Authentication and configuration

[Back to README](../README.md)

## Authentication

Pass credentials at runtime, never in a Dockerfile or image build. Do not commit
`.env`. The repository includes [`.env.example`](../.env.example) as a template.

### GitHub Copilot (default)

```dotenv
COPILOT_GITHUB_TOKEN=your-token
MODEL=your-copilot-model-id
```

Set `MODEL` to a model ID available through your Copilot account. Alternatively,
use `MODEL=auto` (also the default when `MODEL` is omitted) to let Copilot choose
the model. The runner passes `auto` to the SDK; it does not pin a particular
model, and the selection can vary. `auto` is supported only in Copilot mode;
Anthropic requires an explicit model ID.

Use a supported OAuth user token or fine-grained PAT with the necessary Copilot
permissions and a Copilot-entitled account. Classic `ghp_` PATs are not supported
by the current SDK. An ordinary GitHub Actions `GITHUB_TOKEN` does not provide
Copilot entitlement. The SDK also discovers `GH_TOKEN` and `GITHUB_TOKEN` if passed
to the container.

### Anthropic

No GitHub token or Copilot subscription is needed for Anthropic inference:

```dotenv
PROVIDER=anthropic
ANTHROPIC_API_KEY=your-api-key
MODEL=your-anthropic-model-id
```

Use an explicit model ID available to your API account; consult Anthropic's
[models](https://platform.claude.com/docs/en/about-claude/models/overview) and
[pricing](https://platform.claude.com/docs/en/about-claude/pricing).
A Claude subscription/login token is not an API key. API usage is billed separately.
Copilot inference is disabled in this mode.

Run the same Docker command from the README with `--env-file .env`.

Other BYOK providers and organization server-to-server authentication are supported
by the SDK but are not exposed by this runner.

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `PROVIDER` | `copilot` | `copilot` or `anthropic` |
| `COPILOT_GITHUB_TOKEN` | — | Copilot authentication |
| `ANTHROPIC_API_KEY` | — | Anthropic authentication |
| `MODEL` | `auto` | Model ID; explicit ID required for Anthropic |
| `AGENTS_DIR` | `/app/agents` in Docker | Agent definitions directory |
| `SKILLS_DIR` | `/app/skills` in Docker; unset locally | Skill bundles directory; override for a custom location |
| `PERMISSIONS` | `read-only` | `read-only` or `all` |
| `TIMEOUT_MS` | `300000` | SDK response wait timeout in milliseconds |

Relative paths resolve against the working directory. Outside Docker, the default
agent directory is `agents` beside `run.mjs`. Supply your definitions there or set
`AGENTS_DIR` explicitly (for example, `./examples/reviewer` when running the example
from source). The base image contains no agent definitions or skills.
`--help` works without credentials.

`npm start` and `npm run test:e2e` load `.env` automatically using Node's built-in
loader. Existing environment variables take precedence. Direct `node run.mjs`
does not load `.env` automatically. Docker requires `--env-file .env` explicitly;
Docker's env-file syntax is not a full shell script, so use simple `KEY=value` lines.

## SDK references

- [Custom agents](https://github.com/microsoft/copilot-sdk/blob/main/docs/features/custom-agents.md)
- [Customization discovery](https://github.com/microsoft/copilot-sdk/blob/main/docs/features/customization-locations.md)
- [Embedded runtime](https://github.com/microsoft/copilot-sdk/blob/main/docs/setup/in-process-runtime.md)
- [Authentication](https://github.com/microsoft/copilot-sdk/blob/main/docs/auth/authenticate.md)
- [BYOK](https://github.com/microsoft/copilot-sdk/blob/main/docs/auth/byok.md)
