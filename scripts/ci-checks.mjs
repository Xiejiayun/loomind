import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

export const DEFAULT_PHASES = [
  [
    { label: "lint", command: "pnpm lint" },
    { label: "typecheck", command: "pnpm typecheck" },
  ],
  [{ label: "test", command: "pnpm test" }],
];

export const DEFAULT_CHECKS = DEFAULT_PHASES.flat();

export function runCommand(label, command, cwd = root) {
  return new Promise((resolveTask) => {
    const started = performance.now();
    const child = spawn(command, {
      cwd,
      shell: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
    });
    const chunks = [];
    child.stdout?.on("data", (chunk) => chunks.push(chunk));
    child.stderr?.on("data", (chunk) => chunks.push(chunk));
    child.on("error", (error) => {
      resolveTask({
        label,
        code: 1,
        durationSec: (performance.now() - started) / 1000,
        output: Buffer.concat(chunks).toString("utf8") + `\n${error.message}\n`,
      });
    });
    child.on("close", (code, signal) => {
      resolveTask({
        label,
        code: code ?? (signal ? 1 : 0),
        durationSec: (performance.now() - started) / 1000,
        output: Buffer.concat(chunks).toString("utf8"),
      });
    });
  });
}

export async function runParallelChecks(checks = DEFAULT_CHECKS, runner = runCommand) {
  const started = performance.now();
  const results = await Promise.all(checks.map((item) => runner(item.label, item.command)));
  const failed = results.filter((result) => result.code !== 0);
  return {
    ok: failed.length === 0,
    totalSec: (performance.now() - started) / 1000,
    results,
    failed,
  };
}

export async function runCheckPhases(phases = DEFAULT_PHASES, runner = runCommand) {
  const started = performance.now();
  const results = [];
  for (const phase of phases) {
    const phaseResults = await Promise.all(phase.map((item) => runner(item.label, item.command)));
    results.push(...phaseResults);
    if (phaseResults.some((result) => result.code !== 0)) break;
  }
  const failed = results.filter((result) => result.code !== 0);
  return {
    ok: failed.length === 0,
    totalSec: (performance.now() - started) / 1000,
    results,
    failed,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const summary = await runCheckPhases();
  for (const result of summary.results) {
    const status = result.code === 0 ? "PASS" : `FAIL (exit ${result.code})`;
    console.log(`\n=== [ci-checks] ${result.label}: ${status} in ${result.durationSec.toFixed(2)}s ===`);
    if (result.output.trim()) {
      const stream = result.code === 0 ? process.stdout : process.stderr;
      stream.write(result.output.endsWith("\n") ? result.output : `${result.output}\n`);
    }
  }
  console.log(`\n[ci-checks] Completed ${summary.results.length} checks in ${summary.totalSec.toFixed(2)}s (${summary.ok ? "all passed" : `${summary.failed.length} failed`}).`);
  if (!summary.ok) process.exit(1);
}
