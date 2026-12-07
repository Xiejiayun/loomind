import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

export function assertBuildOnlyPackHooks(manifest) {
  const scripts = manifest.scripts ?? {};
  if (
    !scripts.build ||
    scripts.prepack !== "node --run build" ||
    scripts.prepare ||
    scripts.postpack ||
    scripts.prepublish ||
    scripts.prepublishOnly
  ) {
    throw new Error(`${manifest.name}: CI packing can only skip the existing build-only prepack hook. Update the CI build contract before adding pack lifecycle work.`);
  }
}

export function cleanSdkDistDirs(repoRoot = root) {
  const packagesDir = join(repoRoot, "packages");
  for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const distDir = join(packagesDir, entry.name, "dist");
    if (existsSync(distDir)) {
      rmSync(distDir, { recursive: true, force: true });
    }
  }
  const packedDir = join(repoRoot, "dist", "packages");
  if (existsSync(packedDir)) {
    rmSync(packedDir, { recursive: true, force: true });
  }
}

function runPhase(label, command, signal) {
  return new Promise((resolvePhase, rejectPhase) => {
    const started = performance.now();
    const child = spawn(command, { cwd: root, shell: true, stdio: "inherit" });
    const onAbort = () => {
      if (!child.killed) {
        try {
          child.kill("SIGTERM");
        } catch {
          // Process may have already exited
        }
      }
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    child.on("error", (err) => {
      signal?.removeEventListener("abort", onAbort);
      rejectPhase(err);
    });
    child.on("close", (code) => {
      signal?.removeEventListener("abort", onAbort);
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

  // Purge stale package build outputs and old tarballs so renamed/deleted files
  // can never leak into freshly packed SDK archives.
  cleanSdkDistDirs(root);

  // CI has already type-checked this checkout. Build SDKs and web assets concurrently
  // (apps/web consumes workspace package sources directly), then immediately pack the
  // freshly built SDK outputs so archives always come from this run.
  const started = performance.now();
  const controller = new AbortController();
  const failFast = (promise) =>
    promise.catch((error) => {
      controller.abort();
      throw error;
    });

  await Promise.all([
    failFast(
      runPhase("SDK build", 'pnpm -r --filter "./packages/*" build', controller.signal).then(() =>
        runPhase("Pack freshly built SDKs", 'pnpm -r --filter "./packages/*" --config.ignoreScripts=true pack --pack-destination dist/packages', controller.signal),
      ),
    ),
    failFast(runPhase("Web assets", "pnpm --filter @mindmap/web run build:assets", controller.signal)),
  ]);
  console.log(`[build:ci] Total: ${((performance.now() - started) / 1000).toFixed(2)}s`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildForCi();
}
