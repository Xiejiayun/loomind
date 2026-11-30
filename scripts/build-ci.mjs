import { execSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

export function assertBuildOnlyPackHooks(manifest) {
  const scripts = manifest.scripts ?? {};
  if (!scripts.build || scripts.prepack !== "node --run build" || scripts.prepare || scripts.postpack) {
    throw new Error(`${manifest.name}: CI packing can only skip the existing build-only prepack hook. Update the CI build contract before adding pack lifecycle work.`);
  }
}

export function buildForCi() {
  for (const entry of readdirSync(join(root, "packages"), { withFileTypes: true })) {
    const manifest = join(root, "packages", entry.name, "package.json");
    if (entry.isDirectory() && existsSync(manifest)) {
      assertBuildOnlyPackHooks(JSON.parse(readFileSync(manifest, "utf8")));
    }
  }

  // CI has already type-checked this checkout. Build and pack together so archives
  // always use this run's outputs; never reuse archives from another job or SHA.
  const phases = [
    ["SDK build", 'pnpm -r --filter "./packages/*" build'],
    ["Web assets", "pnpm --filter @mindmap/web run build:assets"],
    ["Pack freshly built SDKs", 'pnpm -r --filter "./packages/*" --config.ignoreScripts=true pack --pack-destination dist/packages'],
  ];
  for (const [label, command] of phases) {
    const started = performance.now();
    execSync(command, { cwd: root, stdio: "inherit" });
    console.log(`[build:ci] ${label}: ${((performance.now() - started) / 1000).toFixed(2)}s`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildForCi();
}
