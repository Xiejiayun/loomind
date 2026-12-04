import { spawn } from "node:child_process";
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

function runPhase(label, command) {
  return new Promise((resolvePhase, rejectPhase) => {
    const started = performance.now();
    const child = spawn(command, { cwd: root, shell: true, stdio: "inherit" });
    child.on("error", rejectPhase);
    child.on("close", (code) => {
      if (code !== 0) {
        rejectPhase(new Error(`[build:ci] ${label} failed with exit code ${code}`));
        return;
      }
      console.log(`[build:ci] ${label}: ${((performance.now() - started) / 1000).toFixed(2)}s`);
      resolvePhase();
    });
  });
}

export async function buildForCi() {
  for (const entry of readdirSync(join(root, "packages"), { withFileTypes: true })) {
    const manifest = join(root, "packages", entry.name, "package.json");
    if (entry.isDirectory() && existsSync(manifest)) {
      assertBuildOnlyPackHooks(JSON.parse(readFileSync(manifest, "utf8")));
    }
  }

  // CI has already type-checked this checkout. Build SDKs and web assets concurrently
  // (apps/web consumes workspace package sources directly), then immediately pack the
  // freshly built SDK outputs so archives always come from this run.
  const started = performance.now();
  await Promise.all([
    runPhase("SDK build", 'pnpm -r --filter "./packages/*" build').then(() =>
      runPhase("Pack freshly built SDKs", 'pnpm -r --filter "./packages/*" --config.ignoreScripts=true pack --pack-destination dist/packages'),
    ),
    runPhase("Web assets", "pnpm --filter @mindmap/web run build:assets"),
  ]);
  console.log(`[build:ci] Total: ${((performance.now() - started) / 1000).toFixed(2)}s`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildForCi();
}
