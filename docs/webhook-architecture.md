# Webhook architecture

Target architecture: run the same packaged agent from events in different systems,
using small provider-specific adapters around the reusable agent runtime.

```text
GitHub webhook ──→ GitHub adapter ──┐
GitLab webhook ──→ GitLab adapter ──┼──→ Job queue → Agent runtime
Other webhook ──→ Other adapter ───┘                      │
                                                         ▼
                                              Provider result delivery
```

Each integration is responsible for:

- **Verification:** authenticate incoming requests using the provider's signature
  and webhook secret, or its supported authentication mechanism.
- **Event mapping:** validate and filter events, then translate them into an agent
  task with the context needed to execute it.
- **Result delivery:** send the agent's output back through the provider's API,
  using separately configured credentials.

A common job would identify the delivery, agent, task, source, and result target.
Credentials belong in service configuration, not job payloads. A durable queue
allows quick webhook acknowledgments; delivery IDs allow deduplication on retries.
Treat event content as untrusted input, even when its signature is valid.

For example, the same `reviewer` agent could handle a GitHub pull request or a
GitLab merge request, with its answer posted as a comment or note respectively.
The adapters and context retrieval differ; the agent runtime stays the same.

## Current status

The [HTTP reviewer](../examples/reviewer/README.md) demonstrates direct agent
invocation through `POST /run`. Provider adapters, webhook verification, queueing,
deduplication, and provider result delivery are architectural goals, not currently
implemented features.
