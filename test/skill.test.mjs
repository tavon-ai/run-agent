import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../examples/custom-image/skills/dependency-review/scripts/summarize.mjs", import.meta.url));

test("skill script reports manifest signals without executing lifecycle scripts", async () => {
  const directory = await mkdtemp(join(tmpdir(), "run-agent-skill-"));
  try {
    const manifest = join(directory, "package.json");
    await writeFile(manifest, JSON.stringify({
      name: "fixture",
      scripts: { postinstall: "exit 99", test: "node --test" },
      dependencies: { pinned: "1.2.3", ranged: "^1.0.0", remote: "git+https://example.com/repo" },
    }));
    const output = JSON.parse(execFileSync(process.execPath, [script, manifest], { encoding: "utf8" }));
    assert.equal(output.dependencyCount, 3);
    assert.deepEqual(output.lifecycleScripts, { postinstall: "exit 99" });
    assert.deepEqual(output.dependenciesToReview.map(({ name }) => name), ["ranged", "remote"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("skill script fails clearly for missing arguments or files", () => {
  for (const args of [[], ["/does-not-exist/package.json"]]) {
    const result = spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /dependency-review:/);
  }
});
