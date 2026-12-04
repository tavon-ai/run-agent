# Security and operational limits

[Back to README](../README.md)

- Only load trusted agent definitions. Their configuration can affect behavior
  beyond the prose prompt. Repository and host hooks are disabled by this runner.
- `read-only` is an SDK permission callback, **not an OS sandbox**. It approves
  read requests and denies other request kinds. Use explicit read-only tools and
  read-only mounts as additional controls. Reads can still expose credentials.
- `PERMISSIONS=all` broadly approves runtime permission requests, including shell,
  writes, MCP, and network. Agent instructions are not a security boundary.
- Mount only the files needed for the task. Keep `.env`, host credentials, and
  unrelated private files outside project mounts. Git ignore rules do not prevent
  a container from reading a file in a mounted directory.
- Docker isolation is not a complete sandbox for hostile code. Never mount the
  Docker socket, host credentials, or privileged host paths. Do not use
  `--privileged`. Consider `--cap-drop=ALL`, `--security-opt=no-new-privileges`,
  network restrictions, and resource limits for deployment.
- Network access is required for inference. Credentials exist in the container's
  environment; untrusted tools may be able to access them. Pass secrets at runtime
  only. The repository's `.dockerignore` excludes `.env` from the build context.
- The container runs as UID 1000. Mounted files must be readable, and write-capable
  workloads need appropriately writable mounts.
- Sessions/runtime state can be written under the container user's home. `--rm`
  discards the container after execution. Avoid persisting that home unless you
  intentionally want to retain potentially sensitive prompts and output.
- `TIMEOUT_MS` bounds the SDK response wait, not the entire container lifecycle.
  Use your scheduler's deadline/cancellation policy for a hard wall-clock limit.
  `--init` is recommended for signal forwarding and child reaping.
