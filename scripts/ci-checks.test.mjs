import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { DEFAULT_CHECKS, DEFAULT_PHASES, runCheckPhases, runParallelChecks } from "./ci-checks.mjs";
import { parseDeployedVersion, verifyProductionDeployment } from "./verify-production-deployment.mjs";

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

const previousVersion = "65bc338f-33b9-4c62-9c46-81a97996c69e";
const expectedVersion = "47c3f83f-5c40-4fac-af4e-c2ff0e46f5c9";
const unexpectedVersion = "fb3a5477-e400-4800-9391-fff86707ebd8";
const approvedCommit = "f7dd56e" + "0".repeat(33);
const productionTarget = {
  expectedVersion,
  commit: approvedCommit,
  accountId: "9198bde6a94accd267e7ead951ed037e",
  workerName: "loomind",
};

function deployment(id, createdOn = "2026-12-11T17:13:21.000Z") {
  return { created_on: createdOn, versions: [{ version_id: id, percentage: 100 }] };
}

function versionMetadata(id, commit = approvedCommit) {
  return { id, metadata: { created_on: "2026-12-11T17:13:20.000Z" }, annotations: { "workers/tag": commit } };
}

function verificationHarness(snapshots, options = {}) {
  const observations = [];
  const waits = [];
  const versionReads = [];
  let reads = 0;
  return {
    observations, waits, versionReads,
    get reads() { return reads; },
    run: () => verifyProductionDeployment({
      target: productionTarget,
      previousVersion,
      readDeployments: async () => snapshots[Math.min(reads++, snapshots.length - 1)],
      readVersion: async id => { versionReads.push(id); return versionMetadata(id); },
      onObservation: value => observations.push(structuredClone(value)),
      wait: async ms => { waits.push(ms); },
      ...options,
    }),
  };
}

test("captures exactly one complete Wrangler version marker, including ANSI and CRLF output", () => {
  assert.equal(parseDeployedVersion(`Uploaded loomind\r\n\u001b[32mCurrent Version ID: ${expectedVersion}\u001b[0m\r\n`), expectedVersion);
  for (const output of [
    `Version ID: ${expectedVersion}`,
    "Current Version ID: not-a-uuid",
    `Current Version ID: ${expectedVersion} trailing-text`,
    `Current Version ID: ${expectedVersion}\nCurrent Version ID: ${unexpectedVersion}`,
    `Current Version ID: ${expectedVersion}\nCurrent Version ID: ${expectedVersion}`,
  ]) assert.throws(() => parseDeployedVersion(output), { code: "invalid-deploy-output" });
});

test("confirms only the latest sole 100% uploaded version and its exact approved commit tag", async () => {
  const harness = verificationHarness([[
    deployment(expectedVersion),
    deployment(previousVersion, "2026-12-11T17:00:00.000Z"),
  ]]);
  const result = await harness.run();
  assert.equal(result.status, "confirmed");
  assert.equal(result.lastObservation.version.commit, approvedCommit);
  assert.deepEqual(harness.versionReads, [expectedVersion]);
  assert.deepEqual(harness.waits, []);
});

test("retries empty or previous-version observations then confirms the expected version", async () => {
  const harness = verificationHarness([[], [deployment(previousVersion)], [deployment(expectedVersion)]]);
  const result = await harness.run();
  assert.equal(result.attempts, 3);
  assert.deepEqual(harness.waits, [5000, 5000]);
  assert.deepEqual(harness.observations.map(item => item.reason), [
    "deployments-not-visible", "previous-version-visible", "expected-version-active",
  ]);
});

test("old or invisible deployments never succeed and stop after seven observations", async () => {
  for (const snapshot of [[], [deployment(previousVersion)]]) {
    const harness = verificationHarness([snapshot]);
    await assert.rejects(harness.run(), { code: "confirmation-timeout" });
    assert.equal(harness.reads, 7);
    assert.deepEqual(harness.waits, Array(6).fill(5000));
    assert.equal(harness.observations.at(-1).status, "failed");
  }
});

test("an unchanged uploaded version fails before any remote observation", async () => {
  for (const id of [previousVersion, previousVersion.toUpperCase()]) {
    const harness = verificationHarness([[deployment(previousVersion)]], {
      target: { ...productionTarget, expectedVersion: id },
    });
    await assert.rejects(harness.run(), { code: "unchanged-version" });
    assert.equal(harness.reads, 0);
    assert.deepEqual(harness.waits, []);
  }
});

test("malformed release identifiers fail before reads and are not copied into diagnostics", async () => {
  const harness = verificationHarness([], {
    target: { ...productionTarget, expectedVersion: "secret-invalid-id", commit: [approvedCommit], extra: "secret-extra" },
    previousVersion: "secret-previous",
  });
  await assert.rejects(harness.run(), { code: "invalid-release-target" });
  assert.equal(harness.reads, 0);
  assert.doesNotMatch(JSON.stringify(harness.observations), /secret/);
});

test("split, malformed, unexpected or ambiguous deployments fail immediately", async () => {
  const invalidCases = [
    [{ deployments: [deployment(expectedVersion)] }, "malformed-deployments"],
    [[{ ...deployment(expectedVersion), created_on: "invalid" }], "malformed-deployments"],
    [[{ ...deployment(expectedVersion), versions: null }], "invalid-traffic"],
    [[{ ...deployment(expectedVersion), versions: [{ version_id: expectedVersion, percentage: 99 }] }], "invalid-traffic"],
    [[{ ...deployment(expectedVersion), versions: [{ version_id: expectedVersion, percentage: "100" }] }], "invalid-traffic"],
    [[{ ...deployment(expectedVersion), versions: [{ version_id: "malformed", percentage: 100 }] }], "invalid-traffic"],
    [[{ ...deployment(expectedVersion), versions: [
      { version_id: expectedVersion, percentage: 50 }, { version_id: previousVersion, percentage: 50 },
    ] }], "invalid-traffic"],
    [[deployment(unexpectedVersion)], "unexpected-version"],
    [[deployment(expectedVersion), deployment(previousVersion)], "ambiguous-latest-deployment"],
  ];
  for (const [snapshot, code] of invalidCases) {
    const harness = verificationHarness([snapshot]);
    await assert.rejects(harness.run(), { code });
    assert.equal(harness.reads, 1);
    assert.deepEqual(harness.waits, []);
    assert.deepEqual(harness.versionReads, []);
  }
});

test("older expected history cannot hide an unexpected active version", async () => {
  const harness = verificationHarness([[
    deployment(expectedVersion, "2026-12-11T17:00:00.000Z"), deployment(unexpectedVersion),
  ]]);
  await assert.rejects(harness.run(), { code: "unexpected-version" });
  assert.equal(harness.observations.at(-1).lastObservation.deployment.versions[0].id, unexpectedVersion);
});

test("wrong or missing SHA tags and mismatched version metadata cannot pass or retry", async () => {
  const invalidCases = [
    [versionMetadata(expectedVersion, "1".repeat(40)), "commit-mismatch"],
    [{ ...versionMetadata(expectedVersion), annotations: {} }, "commit-mismatch"],
    [versionMetadata(unexpectedVersion), "invalid-version-metadata"],
    [{ ...versionMetadata(expectedVersion), metadata: {} }, "invalid-version-metadata"],
    [null, "invalid-version-metadata"],
  ];
  for (const [metadata, code] of invalidCases) {
    const harness = verificationHarness([[deployment(expectedVersion)]], { readVersion: async () => metadata });
    await assert.rejects(harness.run(), { code });
    assert.deepEqual(harness.waits, []);
  }
});

test("read errors are terminal and never copy raw CLI errors into diagnostics", async () => {
  for (const stage of ["readDeployments", "readVersion"]) {
    const harness = verificationHarness([[deployment(expectedVersion)]], {
      [stage]: async () => { throw new Error("CLOUDFLARE_API_TOKEN=secret raw stderr"); },
    });
    await assert.rejects(harness.run(), error => {
      assert.equal(error.code, stage === "readDeployments" ? "deployment-read-failed" : "version-read-failed");
      assert.doesNotMatch(error.message, /secret|stderr/);
      return true;
    });
    assert.deepEqual(harness.waits, []);
    assert.doesNotMatch(JSON.stringify(harness.observations), /secret|stderr/);
  }
});

test("sanitized observations exclude bindings, author emails and arbitrary annotations", async () => {
  const metadata = {
    ...versionMetadata(expectedVersion, "2".repeat(40)),
    resources: { bindings: [{ name: "secret-binding", text: "secret-value" }] },
    author_email: "private@example.com",
  };
  const harness = verificationHarness([[{
    ...deployment(expectedVersion), author_email: "private@example.com", annotations: { note: "secret-value" },
  }]], { readVersion: async () => metadata });
  await assert.rejects(harness.run(), { code: "commit-mismatch" });
  const last = harness.observations.at(-1);
  assert.equal(last.target.expectedVersion, expectedVersion);
  assert.equal(last.lastObservation.version.commit, "2".repeat(40));
  assert.doesNotMatch(JSON.stringify(last), /secret|private|resources|bindings|author_email/);
});

test("verification CLI records its target, rejects changed inputs and returns nonzero on invalid output", context => {
  const root = mkdtempSync(join(tmpdir(), "loomind-deployment-test-"));
  context.after(() => {
    assert.equal(dirname(resolve(root)), resolve(tmpdir()));
    assert.ok(root.startsWith(join(tmpdir(), "loomind-deployment-test-")));
    rmSync(root, { recursive: true, force: true });
  });
  const release = join(root, "loomind-release");
  mkdirSync(release);
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== "path")),
    // No executable search path: these boundary tests must never start Wrangler.
    PATH: root, RUNNER_TEMP: root, GITHUB_SHA: approvedCommit,
    CLOUDFLARE_ACCOUNT_ID: productionTarget.accountId, CLOUDFLARE_WORKER_NAME: productionTarget.workerName,
    GITHUB_STEP_SUMMARY: join(root, "summary.md"),
  };
  const run = mode => spawnSync(process.execPath, [fileURLToPath(new URL("./verify-production-deployment.mjs", import.meta.url)), mode], {
    env, encoding: "utf8",
  });
  writeFileSync(join(release, "deploy-output.log"), `other CLI text secret-value\nCurrent Version ID: ${expectedVersion}\n`);
  assert.equal(run("capture").status, 0);
  assert.deepEqual(JSON.parse(readFileSync(join(release, "deployment-target.json"), "utf8")), productionTarget);
  assert.doesNotMatch(readFileSync(join(release, "deployment-verification.json"), "utf8"), /secret-value/);
  for (const changed of [
    { commit: "1".repeat(40) }, { accountId: "2".repeat(32) }, { workerName: "unexpected-worker" },
  ]) {
    writeFileSync(join(release, "deployment-target.json"), JSON.stringify({ ...productionTarget, ...changed }));
    const mismatch = run("verify");
    assert.equal(mismatch.status, 1);
    assert.match(mismatch.stderr, /release-target-mismatch/);
    assert.equal(JSON.parse(readFileSync(join(release, "deployment-verification.json"), "utf8")).reason, "release-target-mismatch");
  }
  writeFileSync(join(release, "deployment-target.json"), JSON.stringify(productionTarget));
  writeFileSync(join(release, "recovery.json"), JSON.stringify({ commit: "1".repeat(40), previousVersion }));
  const recoveryMismatch = run("verify");
  assert.equal(recoveryMismatch.status, 1);
  assert.match(recoveryMismatch.stderr, /recovery-commit-mismatch/);
  writeFileSync(join(release, "recovery.json"), '{"bookmark":"secret-invalid-json');
  const malformedRecovery = run("verify");
  assert.equal(malformedRecovery.status, 1);
  assert.match(malformedRecovery.stderr, /verification-failed/);
  assert.doesNotMatch(malformedRecovery.stderr, /secret-invalid-json/);
  writeFileSync(join(release, "deploy-output.log"), "Current Version ID: malformed\n");
  const failed = run("capture");
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /invalid-deploy-output/);
  assert.equal(JSON.parse(readFileSync(join(release, "deployment-verification.json"), "utf8")).status, "failed");
});

test("production workflow preserves pipe failure, phase order and restricted diagnostic artifacts", () => {
  const workflow = readFileSync(new URL("../.github/workflows/deploy-production.yml", import.meta.url), "utf8");
  assert.match(workflow, /set -euo pipefail\r?\n\s+pnpm exec wrangler deploy[^\n]+\| tee/);
  assert.match(workflow, /echo "post-deploy"[^\n]+\r?\n\s+node .*verify-production-deployment\.mjs capture/);
  assert.match(workflow, /Confirm active deployment[\s\S]+run: node .*verify-production-deployment\.mjs verify/);
  const upload = workflow.slice(workflow.indexOf("- name: Retain sanitized deployment verification"));
  const paths = upload.match(/path: \|\r?\n((?:\s+\$\{\{ runner\.temp \}\}[^\n]+\r?\n)+)/)?.[1];
  assert.ok(paths);
  assert.deepEqual(paths.trim().split(/\r?\n/).map(line => line.trim()), [
    "${{ runner.temp }}/loomind-release/deployment-target.json",
    "${{ runner.temp }}/loomind-release/deployment-verification.json",
  ]);
  assert.doesNotMatch(paths, /\*|secrets|recovery|deploy-output/);
});
