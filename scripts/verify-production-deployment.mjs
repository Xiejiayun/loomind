import { execFile } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify, stripVTControlCharacters } from "node:util";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA = /^[0-9a-f]{40}$/;
const ACCOUNT = /^[0-9a-f]{32}$/;
const WORKER = /^[a-z0-9][a-z0-9-]{0,62}$/;
const ATTEMPTS = 7;
const RETRY_DELAY_MS = 5000;
const runFile = promisify(execFile);

class DeploymentVerificationError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function failure(code, message) {
  return new DeploymentVerificationError(code, message);
}

function safeFailure(error) {
  return error instanceof DeploymentVerificationError ? error
    : failure("verification-failed", "Unable to read or record production verification inputs");
}

function uuid(value) {
  return typeof value === "string" && UUID.test(value) ? value.toLowerCase() : null;
}

function matchingString(value, pattern) {
  return typeof value === "string" && pattern.test(value) ? value : null;
}

function timestamp(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString() : null;
}

export function parseDeployedVersion(stdout) {
  // Wrangler 4.164.0 deploy prints this label only after its deployment succeeds.
  const lines = stripVTControlCharacters(stdout).split(/\r?\n/)
    .filter(line => /^\s*Current Version ID:/.test(line));
  const match = lines.length === 1 && /^\s*Current Version ID:\s*(\S+)\s*$/.exec(lines[0]);
  const version = match && uuid(match[1]);
  if (!version) throw failure("invalid-deploy-output", "Expected exactly one valid Current Version ID from successful Wrangler deploy output");
  return version;
}

function sanitizedDeployment(deployment) {
  return {
    id: uuid(deployment?.id),
    createdOn: timestamp(deployment?.created_on),
    versions: Array.isArray(deployment?.versions) ? deployment.versions.map(version => ({
      id: uuid(version?.version_id),
      percentage: typeof version?.percentage === "number" && Number.isFinite(version.percentage)
        ? version.percentage : null,
    })) : null,
  };
}

function sanitizedVersion(version) {
  const tag = version?.annotations?.["workers/tag"];
  return {
    id: uuid(version?.id),
    createdOn: timestamp(version?.metadata?.created_on),
    // Do not retain resources, bindings, author information or arbitrary annotations.
    commit: typeof tag === "string" && SHA.test(tag) ? tag : null,
  };
}

export async function verifyProductionDeployment({
  target, previousVersion, readDeployments, readVersion,
  onObservation = () => {},
  wait = ms => new Promise(resolveWait => setTimeout(resolveWait, ms)),
}) {
  const diagnostic = {
    target: {
      expectedVersion: uuid(target?.expectedVersion),
      commit: matchingString(target?.commit, SHA),
      accountId: matchingString(target?.accountId, ACCOUNT),
      workerName: matchingString(target?.workerName, WORKER),
    },
    previousVersion: uuid(previousVersion),
    status: "pending",
    reason: null,
    attempts: 0,
    lastObservation: null,
  };
  target = diagnostic.target;
  previousVersion = diagnostic.previousVersion;
  try {
    if (Object.values(target).some(value => value === null) || !previousVersion) {
      throw failure("invalid-release-target", "Expected version, commit, account, Worker and previous version must be valid release identifiers");
    }
    if (target.expectedVersion === previousVersion) {
      throw failure("unchanged-version", "The uploaded version must differ from the pre-deployment version");
    }
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      diagnostic.attempts = attempt;
      diagnostic.lastObservation = { deployment: null, version: null };
      let deployments;
      try {
        deployments = await readDeployments();
      } catch {
        throw failure("deployment-read-failed", "Cannot read deployment JSON; inspect Wrangler access and availability before retrying the release");
      }
      if (!Array.isArray(deployments)) {
        throw failure("malformed-deployments", "Deployment response must be an array");
      }
      if (deployments.length > 0) {
        if (deployments.some(item => !timestamp(item?.created_on))) {
          throw failure("malformed-deployments", "Every deployment must have a valid creation timestamp");
        }
        // Wrangler list JSON is chronological; sort explicitly instead of relying on its order.
        const sorted = [...deployments].sort((a, b) => Date.parse(b.created_on) - Date.parse(a.created_on));
        const latest = sanitizedDeployment(sorted[0]);
        diagnostic.lastObservation.deployment = latest;
        if (sorted.length > 1 && Date.parse(sorted[0].created_on) === Date.parse(sorted[1].created_on)) {
          throw failure("ambiguous-latest-deployment", "Cannot identify one latest deployment from equal creation timestamps");
        }
        if (!Array.isArray(latest.versions) || latest.versions.length !== 1 ||
            !latest.versions[0].id || latest.versions[0].percentage !== 100) {
          throw failure("invalid-traffic", "Latest deployment must have exactly one valid version at 100%; split or malformed traffic cannot be confirmed");
        }
        const activeVersion = latest.versions[0].id;
        if (activeVersion !== target.expectedVersion && activeVersion !== previousVersion) {
          throw failure("unexpected-version", "Latest deployment is neither the expected uploaded version nor the recorded previous version");
        }
        let version;
        try {
          version = await readVersion(activeVersion);
        } catch {
          throw failure("version-read-failed", "Cannot read active version JSON; the uploaded version has not been verified");
        }
        // Wrangler 4.164.0 versions view --json returns the API version object directly.
        diagnostic.lastObservation.version = sanitizedVersion(version);
        if (diagnostic.lastObservation.version.id !== activeVersion || !diagnostic.lastObservation.version.createdOn) {
          throw failure("invalid-version-metadata", "Version metadata must match the active version ID and contain a valid creation timestamp");
        }
        if (activeVersion === target.expectedVersion) {
          if (diagnostic.lastObservation.version.commit !== target.commit) {
            throw failure("commit-mismatch", "Active version workers/tag does not match the approved GitHub commit");
          }
          diagnostic.status = "confirmed";
          diagnostic.reason = "expected-version-active";
          onObservation(diagnostic);
          return diagnostic;
        }
        diagnostic.reason = "previous-version-visible";
      } else {
        diagnostic.reason = "deployments-not-visible";
      }
      // Only an empty list or the previously recorded sole 100% version may be transient.
      diagnostic.status = "waiting";
      onObservation(diagnostic);
      if (attempt < ATTEMPTS) await wait(RETRY_DELAY_MS);
    }
    throw failure("confirmation-timeout", "Expected Worker version was not confirmed after 7 read-only observations over at least 30 seconds");
  } catch (cause) {
    const error = safeFailure(cause);
    diagnostic.status = "failed";
    diagnostic.reason = error.code ?? "verification-failed";
    onObservation(diagnostic);
    throw error;
  }
}

function releaseTarget(env) {
  if (!SHA.test(env.GITHUB_SHA ?? "") || !ACCOUNT.test(env.CLOUDFLARE_ACCOUNT_ID ?? "") ||
      !WORKER.test(env.CLOUDFLARE_WORKER_NAME ?? "")) {
    throw failure("invalid-release-target", "Approved commit, Cloudflare account and Worker name are required");
  }
  return {
    commit: env.GITHUB_SHA,
    accountId: env.CLOUDFLARE_ACCOUNT_ID,
    workerName: env.CLOUDFLARE_WORKER_NAME,
  };
}

async function readWranglerJson(args) {
  const { stdout } = await runFile("pnpm", ["exec", "wrangler", ...args], {
    cwd: fileURLToPath(new URL("../apps/web/", import.meta.url)),
    timeout: 20000,
    maxBuffer: 2 * 1024 * 1024,
    env: { ...process.env, NO_COLOR: "1" },
  });
  return JSON.parse(stdout);
}

export async function runVerificationCommand(mode, env = process.env) {
  if (!env.RUNNER_TEMP) throw failure("invalid-release-directory", "RUNNER_TEMP is required");
  const directory = join(env.RUNNER_TEMP, "loomind-release");
  const diagnosticsFile = join(directory, "deployment-verification.json");
  const targetFile = join(directory, "deployment-target.json");
  const target = releaseTarget(env);
  let lastDiagnostic;
  const record = diagnostic => {
    writeFileSync(diagnosticsFile, JSON.stringify(diagnostic, null, 2) + "\n");
    lastDiagnostic = diagnostic;
  };
  try {
    if (mode === "capture") {
      target.expectedVersion = parseDeployedVersion(readFileSync(join(directory, "deploy-output.log"), "utf8"));
      writeFileSync(targetFile, JSON.stringify(target, null, 2) + "\n");
      record({ target, status: "awaiting-confirmation", attempts: 0, lastObservation: null });
      if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY,
        `- Uploaded Worker version: ${target.expectedVersion}\n`);
      console.log(`Captured uploaded Worker version ${target.expectedVersion}.`);
      return;
    }
    if (mode !== "verify") throw failure("invalid-mode", "Use capture or verify");
    const captured = JSON.parse(readFileSync(targetFile, "utf8"));
    if (Object.entries(target).some(([key, value]) => captured[key] !== value) || !uuid(captured.expectedVersion)) {
      throw failure("release-target-mismatch", "Captured release target does not match the current approved commit, account and Worker");
    }
    target.expectedVersion = uuid(captured.expectedVersion);
    const recovery = JSON.parse(readFileSync(join(directory, "recovery.json"), "utf8"));
    if (recovery.commit !== target.commit) throw failure("recovery-commit-mismatch", "Recovery snapshot does not match the approved commit");
    await verifyProductionDeployment({
      target,
      previousVersion: recovery.previousVersion,
      readDeployments: () => readWranglerJson(["deployments", "list", "--name", target.workerName, "--json"]),
      readVersion: version => readWranglerJson(["versions", "view", version, "--name", target.workerName, "--json"]),
      onObservation: diagnostic => {
        record(diagnostic);
        console.log(`Deployment observation ${diagnostic.attempts}: ${diagnostic.status} (${diagnostic.reason}).`);
      },
    });
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY,
      `- Verified Worker version: ${target.expectedVersion}\n- Verified commit tag: ${target.commit}\n- Automated production smoke: passed\n`);
    console.log("Expected Worker version and approved commit are active at 100%.");
  } catch (cause) {
    const error = safeFailure(cause);
    // Preserve the verifier's last sanitized observation; never persist CLI stderr or resources.
    if (lastDiagnostic?.status !== "failed") {
      record({ target, attempts: 0, lastObservation: null, ...lastDiagnostic, status: "failed", reason: error.code });
    }
    throw error;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runVerificationCommand(process.argv[2]).catch(cause => {
    const error = safeFailure(cause);
    // The error from a remote CLI is deliberately replaced before reaching this boundary.
    console.error(`Production deployment verification failed (${error.code ?? "verification-failed"}): ${error.message}`);
    process.exitCode = 1;
  });
}
