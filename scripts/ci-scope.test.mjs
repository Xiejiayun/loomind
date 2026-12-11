import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { classifyCiScope, getPullRequestChangedFiles, isDeployRelevantPath, isDocsOnlyPath } from "./ci-scope.mjs";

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

test("standalone production verifier changes run its existing CI script-test suite", () => {
  const scope = classifyCiScope(["scripts/verify-production-deployment.mjs"]);
  assert.equal(scope.runCi, true);
  assert.equal(scope.runScriptTests, true);
  assert.equal(scope.runPackageCheck, false);
  assert.equal(scope.deployRelevant, false);
  const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  assert.match(workflow, /node --test[^\n]+scripts\/ci-checks\.test\.mjs/);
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

test("npm-daily.yml, new SDK packages, and AI quality/policy files trigger expected scopes", () => {
  const npmDailyScope = classifyCiScope([".github/workflows/npm-daily.yml"]);
  assert.equal(npmDailyScope.runPackageCheck, true);
  assert.equal(npmDailyScope.runScriptTests, true);

  const newPkgScope = classifyCiScope(["packages/charts/src/index.ts"]);
  assert.equal(newPkgScope.runPackageCheck, true);
  assert.equal(newPkgScope.deployRelevant, true);

  const aiQualityScope = classifyCiScope(["packages/ai/src/quality.ts"]);
  assert.equal(aiQualityScope.runEvalTests, true);
  assert.equal(aiQualityScope.runPackageCheck, true);

  const policyScope = classifyCiScope(["packages/core/src/ai-content-policy.ts"]);
  assert.equal(policyScope.runEvalTests, true);
});

test("getPullRequestChangedFiles does not treat single-parent HEAD as a merge commit without baseSha", (context) => {
  const repo = mkdtempSync(join(tmpdir(), "loomind-ci-scope-git-"));
  context.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git(["init", "-q"]);
  git(["config", "user.name", "Test"]);
  git(["config", "user.email", "test@example.com"]);
  writeFileSync(join(repo, "code.ts"), "export const a = 1;\n");
  git(["add", "code.ts"]);
  git(["commit", "-q", "-m", "base"]);
  const baseSha = git(["rev-parse", "HEAD"]);
  writeFileSync(join(repo, "code.ts"), "export const a = 2;\n");
  git(["add", "code.ts"]);
  git(["commit", "-q", "-m", "code change"]);
  writeFileSync(join(repo, "README.md"), "# docs\n");
  git(["add", "README.md"]);
  git(["commit", "-q", "-m", "docs touch"]);

  // Without baseSha on a single-parent checkout, must fail closed ([]) instead of returning only README.md
  assert.deepEqual(getPullRequestChangedFiles({ cwd: repo }), []);
  // With baseSha, returns the full multi-commit PR diff including code.ts
  const full = getPullRequestChangedFiles({ cwd: repo, baseSha });
  assert.ok(full.includes("code.ts"));
  assert.ok(full.includes("README.md"));
});
