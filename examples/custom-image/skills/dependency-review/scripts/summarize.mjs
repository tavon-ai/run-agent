import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

try {
  if (process.argv.length !== 3) {
    throw new Error("Usage: node summarize.mjs <path/to/package.json>");
  }
  const manifestPath = resolve(process.argv[2]);
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error("Expected a JSON object");
  }
  const lifecycleNames = ["preinstall", "install", "postinstall", "prepare", "prepublish", "prepublishOnly"];
  const lifecycleScripts = Object.fromEntries(
    Object.entries(manifest.scripts || {}).filter(([name]) => lifecycleNames.includes(name)),
  );
  const dependencies = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]
    .flatMap((section) => Object.entries(manifest[section] || {}).map(([name, version]) => ({
      section, name, version,
      // Conservative reproducibility signal, not a vulnerability assessment.
      exactVersion: typeof version === "string" && /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(version),
    })));
  console.log(JSON.stringify({
    manifestPath,
    name: manifest.name ?? null,
    lifecycleScripts,
    dependencyCount: dependencies.length,
    dependenciesToReview: dependencies.filter((dependency) => !dependency.exactVersion),
    limitations: "Manifest-only review signals; no advisory lookup or transitive dependency analysis.",
  }, null, 2));
} catch (error) {
  console.error(`dependency-review: ${error.message}`);
  process.exitCode = 1;
}
