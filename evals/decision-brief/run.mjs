#!/usr/bin/env node
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== "--out" || !args[1].trim())) {
  console.error("Usage: node evals/decision-brief/run.mjs [--out NEW_OUTPUT_DIRECTORY]");
  process.exit(2);
}
const output = resolve(root, args[1] ?? `.tmp/decision-brief-evaluation-${new Date().toISOString().replace(/[:.]/g, "-")}`);
// Refuse to mix a new result with stale artifacts from an earlier failed run.
mkdirSync(dirname(output), { recursive: true });
try { mkdirSync(output); }
catch (error) {
  if (error.code !== "EEXIST") throw error;
  console.error(`Output already exists; choose a fresh directory: ${output}`);
  process.exit(2);
}
const startedAt = new Date().toISOString();
console.log("Running authored synthetic SDK replays. No model or competitor evaluation will run.");
console.log(`Artifacts: ${output}`);
const result = spawnSync(process.execPath, [
  resolve(root, "node_modules/vitest/vitest.mjs"), "run", "packages/editor/test/decision-brief-evaluation.test.ts",
], { cwd: root, env: { ...process.env, LOOMIND_DECISION_EVAL_OUT: output }, stdio: "inherit" });
const exitCode = result.status ?? 1;
writeFileSync(resolve(output, "run-status.json"), `${JSON.stringify({
  startedAt, endedAt: new Date().toISOString(), exitCode, signal: result.signal,
  status: exitCode === 0 ? "passed" : "failed", error: result.error?.message ?? null,
  modelExecution: "not-run", competitorEvaluation: "not-run", humanScoring: "not-run",
}, null, 2)}\n`, "utf8");
process.exit(exitCode);
