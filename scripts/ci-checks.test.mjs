import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_CHECKS, DEFAULT_PHASES, runCheckPhases, runParallelChecks } from "./ci-checks.mjs";

test("runs lint, typecheck, and test concurrently and reports success", async () => {
  const started = [];
  const summary = await runParallelChecks(DEFAULT_CHECKS, async (label) => {
    started.push(label);
    return { label, code: 0, durationSec: 0.1, output: `${label} ok\n` };
  });
  assert.equal(summary.ok, true);
  assert.deepEqual(started, ["lint", "typecheck", "test"]);
  assert.equal(summary.failed.length, 0);
});

test("runs lint and typecheck in parallel before tests and stops on phase failure", async () => {
  const ran = [];
  const summary = await runCheckPhases(DEFAULT_PHASES, async (label) => {
    ran.push(label);
    return { label, code: label === "lint" ? 1 : 0, durationSec: 0.1, output: label };
  });
  assert.equal(summary.ok, false);
  assert.deepEqual(ran, ["lint", "typecheck"]);
  assert.deepEqual(summary.failed.map((r) => r.label), ["lint"]);
});

test("collects all failures without short-circuiting other parallel checks", async () => {
  const summary = await runParallelChecks(DEFAULT_CHECKS, async (label) => ({
    label,
    code: label === "typecheck" ? 2 : 0,
    durationSec: 0.2,
    output: label === "typecheck" ? "type error" : "ok",
  }));
  assert.equal(summary.ok, false);
  assert.equal(summary.results.length, 3);
  assert.deepEqual(summary.failed.map((r) => r.label), ["typecheck"]);
});

test("streams single-task phases while buffering multi-task phases", async () => {
  const seen = [];
  const summary = await runCheckPhases(DEFAULT_PHASES, async (label, _cmd, _cwd, opts) => {
    seen.push({ label, stream: Boolean(opts?.stream) });
    return { label, code: 0, durationSec: 0.1, output: "", streamed: Boolean(opts?.stream) };
  });
  assert.equal(summary.ok, true);
  assert.deepEqual(seen, [
    { label: "lint", stream: false },
    { label: "typecheck", stream: false },
    { label: "test", stream: true },
  ]);
});
