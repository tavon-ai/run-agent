# PRD: Opt-in restart recovery for Pi Durable

Status: Proposed. Depends on the `pi-durable` one-shot adapter passing runtime parity tests. This PRD does not change the default CLI behavior.

## Problem and goal

A worker or container crash currently loses an in-flight agent run. Deployments running expensive or long jobs need to restart a worker, resume the same submission from committed work, and retrieve its result without submitting the prompt again. Deployments that don't opt in must retain the existing command, output, timeout, and ephemeral cleanup behavior.

## Requirements

1. **Explicit job identity and storage.** An opt-in request supplies a stable, caller-generated job ID and a persistent state root. Store one SQLite journal per job on a mount that survives container replacement. Use the job ID as the Durable submission request ID. Reinvocation with the same job ID attaches to the original submission, including a settled result; it never creates another submission. Validate job IDs and prevent path traversal. A host-level lock or lease must prevent two writable harnesses for one job and allow takeover after owner death. SQLite transactions alone do not provide this ownership guarantee.
2. **Reopen the same execution context.** Store non-secret job metadata and keep selected skill bundles at stable per-job paths. Before starting or reopening work, verify the input, agent definition and selected skill contents, workspace identity and path, declared tool and MCP configuration, provider endpoint and model, and adapter compatibility version. Reject drift without modifying the existing job. Rebuild the same explicit tool registry and MCP connections. Supply credentials at runtime, never as job metadata. The host must remount the same workspace; recovery does not roll back workspace changes.
3. **Separate interruption from cancellation.** A crash or explicit worker stop for handoff leaves the job pending. An explicit job cancellation or deadline aborts and settles the job; reopening must not restart it. The deadline must not reset when a replacement worker starts. Specify the signal/stop contract and deadline ownership before shipping. Keep ordinary one-shot signal and timeout behavior unchanged.
4. **No automatic replay of ambiguous side effects.** Never automatically replay interrupted shell, edit/write, or arbitrary MCP operations. Durable can preserve completed tool results and report an interrupted call, but an external effect may have happened before its result was committed. Do not promise exactly-once execution. Only mark an operation replay-safe after documenting why rerunning it is safe. Report retryable model interruptions under a bounded policy.
5. **Protect and manage retained state.** Journals can contain prompts, transcripts, images, and tool output. Use private state permissions, document mount and retention requirements, provide a deletion procedure for settled jobs, and avoid logging journal contents or secret configuration. Keep one-shot runs out of the persistent state root. Document the single-writer and process-crash guarantees, not host-loss or distributed failover guarantees.

## Acceptance criteria

- Kill a worker after a tool result is committed. A fresh worker on the same state and workspace mounts returns the final answer without repeating the completed call or adding a second user prompt.
- Kill a worker during inference and during a mutating tool call. Recovery permits only bounded inference retries and does not automatically re-execute the interrupted mutation. Verify the outcome with a fixture-side counter.
- A second live worker cannot drive the same journal. A replacement can acquire ownership after the prior owner dies.
- Changed input, manifest, skills, tool configuration, model, or workspace fails closed before work resumes. Secrets are not written to job metadata.
- Deadline and explicit cancellation settle the job as cancelled; reattachment does not resume it. A completed job can be reattached without another inference request.
- Existing one-shot tests and non-root container behavior still pass without a persistent volume.

## Out of scope

Multi-writer scheduling, cross-host failover, workspace snapshots, exactly-once external effects, a job service/UI, and migration from existing Pi transcripts. CLI flag or environment variable names are an implementation decision; the existing `run-agent <agent> <prompt>` contract remains the default.
