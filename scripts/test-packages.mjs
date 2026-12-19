import { execFileSync, execSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectArchives } from "./npm-release.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const temp = realpathSync(tmpdir());
const sandbox = mkdtempSync(join(temp, "loomind-sdk-"));
if (dirname(realpathSync(sandbox)) !== temp) throw new Error(`Unexpected cleanup target: ${sandbox}`);
try {
  const consumer = join(sandbox, "examples", "embedded-editor");
  const packages = join(sandbox, "dist", "packages");
  mkdirSync(consumer, { recursive: true });
  mkdirSync(packages, { recursive: true });
  for (const file of ["index.html", "main.tsx", "tsconfig.json"]) {
    copyFileSync(join(root, "examples", "embedded-editor", file), join(consumer, file));
  }
  const manifest = JSON.parse(readFileSync(join(root, "examples", "embedded-editor", "package.json"), "utf8"));
  const version = JSON.parse(readFileSync(join(root, "packages", "core", "package.json"), "utf8")).version;
  for (const { name, file } of inspectArchives(join(root, "dist", "packages"), version)) {
    const filename = name.slice(1).replace("/", "-") + `-${version}.tgz`;
    copyFileSync(file, join(packages, filename));
    manifest.dependencies[name] = `file:../../dist/packages/${filename}`;
  }
  writeFileSync(join(consumer, "package.json"), JSON.stringify(manifest, null, 2));
  copyFileSync(new URL("./check-installed-packages.mjs", import.meta.url), join(consumer, "check.mjs"));
  const options = { cwd: consumer, stdio: "inherit" };
  const installEnv = { ...process.env };
  const npmCache = installEnv.LOOMIND_NPM_CACHE?.trim();
  if (npmCache) {
    for (const key of Object.keys(installEnv)) {
      if (key.toLowerCase() === "npm_config_cache") delete installEnv[key];
    }
    installEnv.npm_config_cache = npmCache;
  }
  execSync("npm install --ignore-scripts --no-audit --no-fund --prefer-offline", { ...options, env: installEnv });
  execSync("npm run build", options);
  const playwright = createRequire(import.meta.url).resolve("@playwright/test");
  execFileSync(process.execPath, ["check.mjs", playwright], options);
} finally {
  if (dirname(realpathSync(sandbox)) === temp) {
    rmSync(sandbox, { recursive: true, force: true, maxRetries: 3 });
  }
}
