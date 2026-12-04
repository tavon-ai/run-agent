// Opt-in: makes a real, billable Anthropic request through the Docker image.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { configuration } from "../run.mjs";

const env = { ...process.env, PROVIDER: "anthropic" };
// Validate before building anything. Never print the configuration or API key.
configuration(["reviewer", "e2e"], env);
const root = fileURLToPath(new URL("../", import.meta.url));
const baseImage = "run-agent:e2e";
const image = "run-agent:packaged-e2e";
const name = `run-agent-e2e-${randomUUID()}`;
const redact = (text) => text.split(env.ANTHROPIC_API_KEY).join("[REDACTED]");
function docker(args, timeout, input) {
  const result = spawnSync("docker", args, {
    cwd: root, env, input, encoding: "utf8", timeout, maxBuffer: 10 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    throw new Error(redact(`Docker command failed: ${result.error?.message || result.status}\n${result.stdout || ""}\n${result.stderr || ""}`));
  }
  return result.stdout;
}

console.log("Building runtime image (no credentials passed to the build)...");
docker(["build", "-t", baseImage, "."], 600_000);
docker([
  "run", "--rm", "--entrypoint", "node", baseImage, "--input-type=module", "-e",
  'import assert from "node:assert/strict"; import fs from "node:fs"; ' +
  'assert.deepEqual(fs.readdirSync("/app/agents"), []); ' +
  'assert.deepEqual(fs.readdirSync("/app/skills"), []); ' +
  'assert.equal(process.env.SKILLS_DIR, "/app/skills");',
], 30_000);
console.log("PASS: base image contains no agent definitions or skills.");
console.log("Packaging the example agent into its own image...");
// Use the runtime under test without adding test-only options to the example.
const exampleDockerfile = readFileSync(new URL("../examples/reviewer/Dockerfile", import.meta.url), "utf8");
assert.match(exampleDockerfile, /^FROM ghcr\.io\/tavon-ai\/run-agent:[^\s]+$/m);
const testDockerfile = exampleDockerfile.replace(/^FROM .+$/m, `FROM ${baseImage}`);
docker([
  "build", "-f", "-", "-t", image, "examples/reviewer",
], 600_000, testDockerfile);
let fixture;
try {
  console.log("Running authenticated Anthropic review (billable API request)...");
  const output = docker([
    "run", "--rm", "--init", "--name", name,
    "--cap-drop=ALL", "--security-opt=no-new-privileges",
    "-e", "PROVIDER=anthropic", "-e", "ANTHROPIC_API_KEY", "-e", "MODEL",
    "-e", "TIMEOUT_MS=120000", "--entrypoint", "node", image, "/app/run.mjs", "reviewer",
    "Review this JavaScript function for correctness: function add(a, b) { return a - b; } " +
    "Explain the bug and show the corrected return expression. Do not use tools.",
  ], 180_000);
  assert.ok(output.trim(), "Expected nonempty stdout");
  // Avoid exact prose matching while requiring a concrete correction.
  assert.match(output, /a\s*\+\s*b/, "Review must identify addition as the correction");
  console.log("PASS: container returned a review identifying the correction a + b.");

  fixture = mkdtempSync(join(tmpdir(), "run-agent-e2e-"));
  chmodSync(fixture, 0o755); // The non-root container user must be able to read it.
  env.E2E_FIXTURE_NAME = `e2e-fixture-${randomUUID()}`;
  const manifest = JSON.stringify({
    name: env.E2E_FIXTURE_NAME,
    scripts: { postinstall: "echo E2E_LIFECYCLE_MUST_NOT_RUN; exit 97" },
    dependencies: { "e2e-pinned": "1.2.3", "e2e-ranged": "^1.0.0" },
  }, null, 2);
  writeFileSync(join(fixture, "package.json"), manifest, { mode: 0o644 });
  console.log("Running authenticated skill-execution test (billable API requests)...");
  const skillOutput = docker([
    "run", "--rm", "--init", "--name", name,
    "--cap-drop=ALL", "--security-opt=no-new-privileges",
    "-e", "PROVIDER=anthropic", "-e", "ANTHROPIC_API_KEY", "-e", "MODEL",
    "-e", "E2E_FIXTURE_NAME", "-e", "PERMISSIONS=all", "-e", "TIMEOUT_MS=180000",
    "-v", `${fixture}:/workspace:ro`,
    "-v", `${join(root, "scripts/e2e-skill.mjs")}:/app/e2e-skill.mjs:ro`,
    "--entrypoint", "node", image, "/app/e2e-skill.mjs",
  ], 240_000);
  assert.match(skillOutput, /PASS: SDK events confirm/);
  assert.equal(readFileSync(join(fixture, "package.json"), "utf8"), manifest);
  console.log(skillOutput.trim());

  console.log("Running authenticated HTTP review (billable API request)...");
  docker([
    "run", "-d", "--rm", "--init", "--name", name,
    "--cap-drop=ALL", "--security-opt=no-new-privileges",
    "-e", "PROVIDER=anthropic", "-e", "ANTHROPIC_API_KEY", "-e", "MODEL",
    "-e", "TIMEOUT_MS=120000", "-p", "127.0.0.1::8080", image,
  ], 30_000);
  const port = docker(["port", name, "8080/tcp"], 15_000).trim().split(":").at(-1);
  const url = `http://127.0.0.1:${port}`;
  let healthy = false;
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      const health = await fetch(`${url}/health`, { signal: AbortSignal.timeout(2000) });
      healthy = health.ok && (await health.json()).status === "ok";
    } catch { /* Wait for the server to listen. */ }
    if (healthy) break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  assert.ok(healthy, "HTTP container must become healthy");
  const response = await fetch(`${url}/run`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt:
      "Review function add(a, b) { return a - b; }. Show the corrected return expression. Do not use tools.",
    }),
    signal: AbortSignal.timeout(180_000),
  });
  assert.equal(response.status, 200, "HTTP review must succeed");
  assert.match((await response.json()).answer, /a\s*\+\s*b/);
  console.log("PASS: HTTP service is healthy and POST /run returns the correction a + b.");
} finally {
  // Also remove containers left running after a client-side timeout or failure.
  spawnSync("docker", ["rm", "-f", name], { encoding: "utf8", timeout: 15_000 });
  if (fixture) rmSync(fixture, { recursive: true, force: true });
}
