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

const MAX_BUFFERED_BYTES = 4 * 1024 * 1024;

export function runCommand(label, command, cwd = root, options = {}) {
  const { stream = false } = options;
  return new Promise((resolveTask) => {
    const started = performance.now();
    if (stream) {
      console.log(`\n=== [ci-checks] ${label}: streaming ===`);
    }
    const child = spawn(command, {
      cwd,
      shell: true,
      stdio: stream ? ["ignore", "inherit", "inherit"] : ["ignore", "pipe", "pipe"],
      env: process.env,
    });
    const chunks = [];
    let bufferedBytes = 0;
    let truncated = false;
    const appendChunk = (chunk) => {
      if (bufferedBytes + chunk.length <= MAX_BUFFERED_BYTES) {
        chunks.push(chunk);
        bufferedBytes += chunk.length;
      } else {
        const remaining = MAX_BUFFERED_BYTES - bufferedBytes;
        if (remaining > 0) {
          chunks.push(chunk.subarray(0, remaining));
          bufferedBytes += remaining;
        }
        truncated = true;
      }
    };
    child.stdout?.on("data", appendChunk);
    child.stderr?.on("data", appendChunk);
    const formatOutput = (extra = "") => {
      const base = Buffer.concat(chunks).toString("utf8");
      const suffix = truncated ? "\n...[ci-checks] output truncated after 4 MiB...\n" : "";
      return `${base}${suffix}${extra}`;
    };
    child.on("error", (error) => {
      resolveTask({
        label,
        code: 1,
        durationSec: (performance.now() - started) / 1000,
        output: formatOutput(`\n${error.message}\n`),
        streamed: stream,
      });
    });
    child.on("close", (code, signal) => {
      resolveTask({
        label,
        code: code ?? (signal ? 1 : 0),
        durationSec: (performance.now() - started) / 1000,
        output: formatOutput(),
        streamed: stream,
      });
    });
  });
}

export async function runParallelChecks(checks = DEFAULT_CHECKS, runner = runCommand) {
  const started = performance.now();
  const stream = checks.length === 1;
  const results = await Promise.all(checks.map((item) => runner(item.label, item.command, root, { stream })));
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
    const stream = phase.length === 1;
    const phaseResults = await Promise.all(phase.map((item) => runner(item.label, item.command, root, { stream })));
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
    if (!result.streamed && result.output.trim()) {
      const stream = result.code === 0 ? process.stdout : process.stderr;
      stream.write(result.output.endsWith("\n") ? result.output : `${result.output}\n`);
    }
  }
  console.log(`\n[ci-checks] Completed ${summary.results.length} checks in ${summary.totalSec.toFixed(2)}s (${summary.ok ? "all passed" : `${summary.failed.length} failed`}).`);
  if (!summary.ok) process.exit(1);
}
