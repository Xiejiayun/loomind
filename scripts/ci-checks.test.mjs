import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_CHECKS, runParallelChecks } from "./ci-checks.mjs";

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
