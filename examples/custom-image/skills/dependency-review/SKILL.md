---
name: dependency-review
description: Inspect a Node.js package manifest for dependency and lifecycle-script review signals using a bundled read-only script.
---

# Dependency review

When reviewing a Node.js project, locate its package.json and run:

```sh
node /app/skills/dependency-review/scripts/summarize.mjs /workspace/package.json
```

Replace the manifest argument with the actual path, shell-quoted if necessary.
The script parses JSON as data; it does not install dependencies, execute package
scripts, modify files, or make network requests. Do not run npm install, npm run,
or any commands from the repository under review.

Use the JSON output to guide a closer review:

- Inspect lifecycle scripts, especially install hooks, for unexpected execution.
- Check unpinned or non-registry dependencies and explain reproducibility risks.
- Inspect the lockfile and relevant source before making security claims.

These are review signals, not proof of vulnerabilities. This script does not query
advisory databases, resolve transitive dependencies, or replace a vulnerability
scanner. If package.json is absent, skip this step. If script execution is denied,
read the manifest directly and mention the limitation; do not bypass permissions.
