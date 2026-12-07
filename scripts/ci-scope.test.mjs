import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { classifyCiScope, isDeployRelevantPath, isDocsOnlyPath } from "./ci-scope.mjs";

test("docs-only changes skip CI and are not deploy-relevant", () => {
  const scope = classifyCiScope(["README.md", "docs/DEPLOYMENT.md", "AGENTS.md", ".gitignore"]);
  assert.equal(scope.runCi, false);
  assert.equal(scope.runBuildSdk, false);
  assert.equal(scope.runPackageCheck, false);
  assert.equal(scope.runScriptTests, false);
  assert.equal(scope.runEvalTests, false);
  assert.equal(scope.deployRelevant, false);
});

test("recovery JS script under docs/ is NOT treated as docs-only because workspace tests execute it", () => {
  assert.equal(isDocsOnlyPath("docs/RECOVERY_RUNBOOK.md"), true);
  assert.equal(isDocsOnlyPath("docs/recovery/loomind-idb-readonly-recovery.js"), false);
  const scope = classifyCiScope(["docs/recovery/loomind-idb-readonly-recovery.js"]);
  assert.equal(scope.runCi, true);
  assert.equal(scope.runPackageCheck, false);
  assert.equal(scope.deployRelevant, false);
});

test("web-only app changes run core CI + web build, skip SDK package check, and are deploy-relevant", () => {
  const scope = classifyCiScope([
    "apps/web/src/WorkspaceApp.tsx",
    "apps/web/worker/ai.ts",
    "apps/web/migrations/0028_next.sql",
  ]);
  assert.equal(scope.runCi, true);
  assert.equal(scope.runBuildSdk, false);
  assert.equal(scope.runPackageCheck, false);
  assert.equal(scope.runScriptTests, false);
  assert.equal(scope.runEvalTests, false);
  assert.equal(scope.deployRelevant, true);
});

test("SDK source changes run full CI including SDK build & package verification and trigger deploy", () => {
  const scope = classifyCiScope(["packages/editor/src/chrome/AiChatPanel.tsx"]);
  assert.equal(scope.runCi, true);
  assert.equal(scope.runBuildSdk, true);
  assert.equal(scope.runPackageCheck, true);
  assert.equal(scope.deployRelevant, true);
});

test("SDK unit-test-only changes run lint/typecheck/test but skip SDK package check and deploy", () => {
  const scope = classifyCiScope(["packages/core/test/core.test.ts", "apps/web/test/worker.test.ts"]);
  assert.equal(scope.runCi, true);
  assert.equal(scope.runBuildSdk, false);
  assert.equal(scope.runPackageCheck, false);
  assert.equal(scope.deployRelevant, false);
});

test("examples/embedded-editor or packaging script changes trigger SDK package check without deploy", () => {
  const exScope = classifyCiScope(["examples/embedded-editor/main.tsx"]);
  assert.equal(exScope.runCi, true);
  assert.equal(exScope.runBuildSdk, true);
  assert.equal(exScope.runPackageCheck, true);
  assert.equal(exScope.deployRelevant, false);

  const scriptScope = classifyCiScope(["scripts/build-ci.mjs"]);
  assert.equal(scriptScope.runCi, true);
  assert.equal(scriptScope.runPackageCheck, true);
  assert.equal(scriptScope.runScriptTests, true);
  assert.equal(scriptScope.deployRelevant, false);

  const deployWorkflowScope = classifyCiScope([".github/workflows/deploy-production.yml"]);
  assert.equal(deployWorkflowScope.runCi, true);
  assert.equal(deployWorkflowScope.runPackageCheck, false);
  assert.equal(deployWorkflowScope.runScriptTests, true);
  assert.equal(deployWorkflowScope.deployRelevant, false);
});

test("evals/ai-intent changes trigger eval tests without SDK package check or deploy", () => {
  const scope = classifyCiScope(["evals/ai-intent/dataset.json", "evals/ai-intent/scorer.mjs"]);
  assert.equal(scope.runCi, true);
  assert.equal(scope.runPackageCheck, false);
  assert.equal(scope.runEvalTests, true);
  assert.equal(scope.deployRelevant, false);
});

test("packages/ai/src/intent.ts triggers both SDK package check and eval tests and deploy", () => {
  const scope = classifyCiScope(["packages/ai/src/intent.ts"]);
  assert.equal(scope.runCi, true);
  assert.equal(scope.runPackageCheck, true);
  assert.equal(scope.runEvalTests, true);
  assert.equal(scope.deployRelevant, true);
});

test("workflow_call from deploy-production with skipPackageCheck skips SDK packaging while keeping core CI", () => {
  const scope = classifyCiScope([], { eventName: "workflow_call", skipPackageCheck: true });
  assert.equal(scope.runCi, true);
  assert.equal(scope.runBuildSdk, false);
  assert.equal(scope.runPackageCheck, false);
  assert.equal(scope.runScriptTests, true);
});

test("empty changed-file list on PR fails closed to full CI", () => {
  const scope = classifyCiScope([], { eventName: "pull_request" });
  assert.equal(scope.runCi, true);
  assert.equal(scope.runBuildSdk, true);
  assert.equal(scope.runPackageCheck, true);
  assert.equal(scope.runScriptTests, true);
  assert.equal(scope.runEvalTests, true);
});

test("deploy relevance accurately distinguishes runtime assets from tests/docs/workflows/scripts", () => {
  for (const shouldDeploy of [
    "apps/web/src/App.tsx",
    "apps/web/worker/auth.ts",
    "apps/web/migrations/0028_new.sql",
    "apps/web/public/_headers",
    "apps/web/wrangler.jsonc",
    "apps/web/vite.config.ts",
    "apps/web/index.html",
    "apps/web/package.json",
    "packages/core/src/index.ts",
    "packages/ai/src/actions.ts",
    "packages/editor/src/styles.css",
    "package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "tsconfig.base.json",
  ]) {
    assert.equal(isDeployRelevantPath(shouldDeploy), true, `Expected ${shouldDeploy} to be deploy-relevant`);
  }

  for (const shouldNotDeploy of [
    "README.md",
    "AGENTS.md",
    "docs/DEPLOYMENT.md",
    "docs/recovery/loomind-idb-readonly-recovery.js",
    "evals/ai-intent/run.mjs",
    "examples/embedded-editor/main.tsx",
    "scripts/ci-checks.mjs",
    ".github/workflows/ci.yml",
    ".github/workflows/deploy-production.yml",
    ".github/workflows/e2e-manual.yml",
    ".github/workflows/npm-daily.yml",
    "apps/web/e2e/mobile.spec.ts",
    "apps/web/test/worker.test.ts",
    "apps/web/scripts/prepare-local-pro.mjs",
    "packages/core/test/core.test.ts",
    "eslint.config.mjs",
    "playwright.config.ts",
    "vitest.config.ts",
    ".gitignore",
  ]) {
    assert.equal(isDeployRelevantPath(shouldNotDeploy), false, `Expected ${shouldNotDeploy} NOT to trigger deploy`);
  }
});

test("deploy-production.yml paths-ignore stays aligned with ci-scope deploy exclusions", () => {
  const workflow = readFileSync(new URL("../.github/workflows/deploy-production.yml", import.meta.url), "utf8");
  const blockMatch = /paths-ignore:\r?\n((?:\s+-\s+'[^']+'\r?\n)+)/.exec(workflow);
  assert.ok(blockMatch, "deploy-production.yml must define push.paths-ignore");
  const ignored = [...blockMatch[1].matchAll(/-\s+'([^']+)'/g)].map((m) => m[1]);
  assert.ok(ignored.includes("docs/**"));
  assert.ok(ignored.includes("**/*.md"));
  assert.ok(ignored.includes(".github/**"));
  assert.ok(ignored.includes("apps/web/test/**"));
  assert.ok(ignored.includes("apps/web/e2e/**"));
  assert.ok(ignored.includes("packages/*/test/**"));
  assert.ok(ignored.includes("evals/**"));
  assert.ok(ignored.includes("examples/**"));
  assert.ok(ignored.includes("scripts/**"));
});

test("ci.yml does not define top-level concurrency (reusable workflow safety)", () => {
  const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  assert.doesNotMatch(workflow, /^concurrency:/m);
});
