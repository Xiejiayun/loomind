import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveLocalPorts } from "../../../scripts/local-ports.mjs";

export function localWorkerArgs(mode, env) {
  const ports = resolveLocalPorts(env);
  const local = ["--local", "--persist-to", ports.persistTo];
  if (mode === "db") return ["d1", "migrations", "apply", "DB", ...local];
  if (!["dev", "dev-pro", "preview"].includes(mode)) throw new Error(`Unknown local Worker mode: ${mode}`);
  return [
    "dev", ...local, "--ip", "127.0.0.1", "--port", String(mode === "preview" ? ports.webPort : ports.workerPort),
    "--inspector-port", String(ports.inspectorPort), "--no-infer-origin-from-routes", "--var", `AUTH_ORIGIN:${ports.authOrigin}`,
    ...(mode === "preview" ? [] : ["--assets", "./public"]),
    ...(mode === "dev-pro" ? ["--config", "wrangler.pro-local.jsonc"] : []),
  ];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3) throw new Error("Use LOOMIND_PORT_OFFSET or LOOMIND_DEV_PORT to configure local development.");
  const args = localWorkerArgs(process.argv[2]);
  const manifest = new URL(import.meta.resolve("wrangler/package.json"));
  const bin = JSON.parse(readFileSync(manifest, "utf8")).bin.wrangler;
  const cli = fileURLToPath(new URL(bin, manifest));
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: new URL("../", import.meta.url), stdio: "inherit", windowsHide: true,
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
