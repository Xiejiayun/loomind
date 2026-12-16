import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

/**
 * Pure documentation / metadata files that require neither CI builds nor production deployment.
 * Note: `docs/recovery/loomind-idb-readonly-recovery.js` IS tested by `apps/web/test/workspace.test.ts`,
 * so we intentionally exclude non-Markdown code under `docs/` from the docs-only bypass.
 */
const DOCS_ONLY_PATTERNS = [
  /\.md$/i,
  /^LICENSE$/,
  /^docs\/(?!recovery\/.*\.(?:[cm]?js|ts)$)/i,
  /^\.gitignore$/,
  /^apps\/web\/\.gitignore$/,
  /^apps\/web\/\.dev\.vars\.example$/,
  /^packages\/editor\/src\/fonts\/OFL\.txt$/,
];

/**
 * Files whose changes affect the published npm SDK tarballs (`@loomind/core`, `@loomind/ai`, `@loomind/editor`)
 * or their standalone install/consumer verification.
 */
const PACKAGE_CHECK_PATTERNS = [
  /^packages\/[^/]+\/(?!test\/)/,
  /^examples\/embedded-editor\//,
  /^scripts\/(?:build-ci|check-installed-packages|npm-release|test-packages)(?:\.test)?\.mjs$/,
  /^\.github\/workflows\/(?:ci|npm-daily)\.yml$/,
  /^(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|tsconfig\.base\.json|\.nvmrc)$/,
];

/**
 * Files whose changes affect Node script tests (`scripts/*.test.mjs`).
 */
const SCRIPT_TEST_PATTERNS = [
  /^scripts\/local-ports(?:\.test)?\.(?:mjs|d\.mts)$/,
  /^apps\/web\/(?:scripts\/local-worker\.mjs|package\.json|vite\.config\.ts)$/,
  /^playwright(?:\.pitch-charts)?\.config\.ts$/,
  /^scripts\/(?:build-ci|ci-checks|ci-scope|loomind-mcp|npm-release|test-packages|check-installed-packages|verify-production-deployment)(?:\.test)?\.mjs$/,
  /^\.github\/workflows\/(?:ci|deploy-production|e2e-manual|npm-daily)\.yml$/,
  /^(?:package\.json|pnpm-lock\.yaml|\.nvmrc)$/,
];

/**
 * Files whose changes affect offline AI intent eval tests (`evals/ai-intent/eval.test.mjs`).
 */
const EVAL_TEST_PATTERNS = [
  /^evals\/ai-intent\//,
  /^apps\/web\/worker\/ai-intent-router\.ts$/,
  /^packages\/ai\/src\/(?:intent|quality|schema)\.ts$/,
  /^packages\/core\/src\/ai-content-policy\.ts$/,
];

/**
 * Files whose changes do NOT affect the deployed Cloudflare Worker / web bundle / D1 migrations
 * (mirrors `paths-ignore` in `.github/workflows/deploy-production.yml`).
 */
export const DEPLOY_IGNORED_PATTERNS = [
  /\.md$/i,
  /^docs\//,
  /^evals\//,
  /^examples\//,
  /^scripts\//,
  /^\.github\//,
  /^apps\/web\/e2e\//,
  /^apps\/web\/test\//,
  /^apps\/web\/scripts\//,
  /^packages\/[^/]+\/test\//,
  /^(?:eslint\.config\.mjs|playwright\.config\.ts|playwright\.pitch-charts\.config\.ts|tsconfig\.tooling\.json|vitest\.config\.ts|vitest\.performance\.config\.ts|\.gitignore|apps\/web\/\.gitignore|apps\/web\/\.dev\.vars\.example)$/,
];

export function normalizeChangedPath(filePath) {
  return String(filePath ?? "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
}

function matchesAny(filePath, patterns) {
  return patterns.some((pattern) => pattern.test(filePath));
}

export function isDocsOnlyPath(filePath) {
  const normalized = normalizeChangedPath(filePath);
  if (!normalized) return false;
  return matchesAny(normalized, DOCS_ONLY_PATTERNS);
}

export function isDeployRelevantPath(filePath) {
  const normalized = normalizeChangedPath(filePath);
  if (!normalized) return false;
  return !matchesAny(normalized, DEPLOY_IGNORED_PATTERNS);
}

/**
 * Classifies a set of changed files into fine-grained CI scopes.
 *
 * Fail-closed design:
 * - Unknown / empty file lists or non-PR runs default to full checks (except `skipPackageCheck`).
 * - `skipPackageCheck: true` is used by `deploy-production.yml`'s reusable CI gate, since
 *   production only ships Cloudflare Worker + web assets while PR CI and `npm-daily.yml`
 *   still enforce full SDK tarball verification.
 */
export function classifyCiScope(changedFiles, options = {}) {
  const { eventName = "pull_request", skipPackageCheck = false } = options;

  if (eventName !== "pull_request") {
    return {
      runCi: true,
      runBuildSdk: !skipPackageCheck,
      runPackageCheck: !skipPackageCheck,
      runScriptTests: true,
      runMcpTests: true,
      runEvalTests: false,
      deployRelevant: true,
      reason: skipPackageCheck
        ? `${eventName} event (production verification gate: skipping SDK packaging)`
        : `${eventName} event (full CI)`,
    };
  }

  const files = (changedFiles ?? []).map(normalizeChangedPath).filter(Boolean);
  if (files.length === 0) {
    return {
      runCi: true,
      runBuildSdk: !skipPackageCheck,
      runPackageCheck: !skipPackageCheck,
      runScriptTests: true,
      runMcpTests: true,
      runEvalTests: true,
      deployRelevant: true,
      reason: "Unable to determine changed files; falling back to full CI",
    };
  }

  if (files.every(isDocsOnlyPath)) {
    return {
      runCi: false,
      runBuildSdk: false,
      runPackageCheck: false,
      runScriptTests: false,
      runMcpTests: false,
      runEvalTests: false,
      deployRelevant: false,
      reason: "Docs/metadata-only change; skipping heavy CI verification",
    };
  }

  const affectsSdk = files.some((file) => matchesAny(file, PACKAGE_CHECK_PATTERNS));
  const needsPackageCheck = !skipPackageCheck && affectsSdk;
  const needsMcpTests = affectsSdk || files.some((file) => matchesAny(file, [
    /^scripts\/(?:loomind-mcp|ci-scope)(?:\.test)?\.mjs$/,
    /^scripts\/loomind-agent\//,
    /^apps\/web\/scripts\/(?:build-local-agent|local-agent-entry)\.mjs$/,
  ]));
  const needsScriptTests = files.some((file) => matchesAny(file, SCRIPT_TEST_PATTERNS));
  const needsEvalTests = files.some((file) => matchesAny(file, EVAL_TEST_PATTERNS));
  const deployRelevant = files.some(isDeployRelevantPath);

  const labels = ["lint/typecheck/test/web-build"];
  if (needsPackageCheck) labels.push("sdk-package-check");
  if (needsScriptTests) labels.push("script-tests");
  if (needsMcpTests) labels.push("mcp-tests");
  if (needsEvalTests) labels.push("eval-tests");

  return {
    runCi: true,
    runBuildSdk: needsPackageCheck,
    runPackageCheck: needsPackageCheck,
    runScriptTests: needsScriptTests,
    runMcpTests: needsMcpTests,
    runEvalTests: needsEvalTests,
    deployRelevant,
    reason: `Scoped PR CI (${labels.join(", ")})`,
  };
}

export function getPullRequestChangedFiles({ cwd = root, baseSha, headSha = "HEAD" } = {}) {
  // On GitHub Actions `pull_request` events, `HEAD` is a synthetic 2-parent merge commit
  // (`HEAD^1` = current base branch commit, `HEAD^2` = PR head), so `HEAD^1 HEAD`
  // is always the exact PR diff even when `main` advances past `pull_request.base.sha`.
  // Only trust `HEAD^1 HEAD` when `HEAD^2` actually exists; otherwise a single-parent
  // checkout would diff only the last commit rather than the whole PR.
  const candidates = [];
  try {
    execFileSync("git", ["rev-parse", "--verify", "--quiet", `${headSha}^2`], {
      cwd,
      stdio: ["ignore", "ignore", "ignore"],
    });
    candidates.push(["diff", "--name-only", "--no-renames", `${headSha}^1`, headSha]);
  } catch {
    // Not a merge commit — fall back to baseSha range below (or fail closed to full CI).
  }
  if (baseSha) {
    candidates.push(["diff", "--name-only", "--no-renames", `${baseSha}...${headSha}`]);
    candidates.push(["diff", "--name-only", "--no-renames", baseSha, headSha]);
  }

  for (const args of candidates) {
    try {
      const output = execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      const files = output.split(/\r?\n/).map(normalizeChangedPath).filter(Boolean);
      if (files.length > 0) return files;
    } catch {
      // Try next diff range fallback (shallow clones, single-parent checkouts, etc.)
    }
  }
  return [];
}

function writeGithubOutput(filePath, scope) {
  const lines = [
    `run_ci=${scope.runCi}`,
    `run_build_sdk=${scope.runBuildSdk}`,
    `run_package_check=${scope.runPackageCheck}`,
    `run_script_tests=${scope.runScriptTests}`,
    `run_mcp_tests=${scope.runMcpTests}`,
    `run_eval_tests=${scope.runEvalTests}`,
    `deploy_relevant=${scope.deployRelevant}`,
  ];
  appendFileSync(filePath, `${lines.join("\n")}\n`, "utf8");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const eventName = process.env.GITHUB_EVENT_NAME || "pull_request";
  const skipPackageCheck = process.env.CI_SKIP_PACKAGE_CHECK === "true";
  const baseSha = process.env.PR_BASE_SHA || "";
  const changedFiles = eventName === "pull_request" ? getPullRequestChangedFiles({ baseSha }) : [];
  const scope = classifyCiScope(changedFiles, { eventName, skipPackageCheck });

  console.log(`[ci-scope] ${scope.reason}`);
  if (changedFiles.length > 0) {
    console.log(`[ci-scope] Changed files (${changedFiles.length}): ${changedFiles.slice(0, 20).join(", ")}${changedFiles.length > 20 ? ", ..." : ""}`);
  }
  console.log(JSON.stringify(scope, null, 2));

  if (process.env.GITHUB_OUTPUT) {
    writeGithubOutput(process.env.GITHUB_OUTPUT, scope);
  }
}
