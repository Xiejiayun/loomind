import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { compareDailyVersions, needsPublish, packageIds, prepareVersion, publishDaily } from "./npm-release.mjs";

const version = "0.1.0-daily.20261201";
const archives = packageIds.map((id, index) => ({
  name: `@loomind/${id}`, version, integrity: `test-integrity-${id}`,
  dependencies: Object.fromEntries(packageIds.slice(0, index).map(sibling => [`@loomind/${sibling}`, version])),
}));

function metadata(archive, published = false) {
  const record = { dependencies: archive.dependencies, dist: {
    integrity: archive.integrity, attestations: { provenance: { predicateType: "https://slsa.dev/provenance/v1" } },
  } };
  return { name: archive.name, "dist-tags": { latest: "0.1.0", ...(published && { daily: version }) }, versions: published ? { [version]: record } : {} };
}

function workspace(context, versions = ["0.1.0", "0.1.0", "0.1.0"]) {
  const root = mkdtempSync(join(tmpdir(), "loomind-version-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [index, id] of packageIds.entries()) {
    const dir = join(root, "packages", id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({
      name: `@loomind/${id}`,
      version: versions[index],
      license: "SEE LICENSE IN LICENSE",
    }));
  }
  return root;
}

test("bootstrap keeps the stable version; daily follows the original run's Shanghai date", context => {
  const root = workspace(context);
  assert.equal(prepareVersion(root, "bootstrap"), "0.1.0");
  assert.equal(prepareVersion(root, "stage-initial"), "0.1.0");
  assert.equal(prepareVersion(root, "preview", "2026-11-30T15:59:59Z"), "0.1.0-daily.20261130");
  const fresh = workspace(context);
  assert.equal(prepareVersion(fresh, "publish", "2026-11-30T16:00:00Z"), version);
  for (const id of packageIds) assert.equal(JSON.parse(readFileSync(join(fresh, "packages", id, "package.json"))).version, version);
});

test("an inconsistent release train fails before updating a manifest", context => {
  const root = workspace(context, ["0.1.0", "0.2.0", "0.1.0"]);
  assert.throws(() => prepareVersion(root, "publish", "2026-12-01T01:17:00Z"), /must match/);
  assert.equal(JSON.parse(readFileSync(join(root, "packages/core/package.json"))).version, "0.1.0");
});

test("old runs never move a newer or unrecognized daily tag", () => {
  const archive = archives[0];
  const state = metadata(archive);
  for (const newer of ["0.1.0-daily.20261202", "0.10.0-daily.20261130", "unexpected"]) {
    state["dist-tags"].daily = newer;
    assert.throws(() => needsPublish(archive, state), /Refusing/);
  }
  state["dist-tags"].daily = "0.1.0-daily.20261130";
  assert.ok(needsPublish(archive, state));
});

test("an already published version must match its integrity, provenance, tag and dependencies", () => {
  const archive = archives[2];
  const state = metadata(archive, true);
  assert.equal(needsPublish(archive, state), false);
  const existing = state.versions[version];
  assert.throws(() => needsPublish({ ...archive, integrity: "different" }, state), /different bytes/);
  const mismatched = structuredClone(state);
  mismatched.versions[version].dependencies["@loomind/core"] = "0.1.0";
  assert.throws(() => needsPublish(archive, mismatched));
  delete state["dist-tags"].daily;
  assert.throws(() => needsPublish(archive, state), /tag does not match/);
  delete existing.dist.attestations;
  assert.throws(() => needsPublish(archive, state), /no npm provenance/);
});

test("a failed registry preflight prevents all writes, including earlier packages", async () => {
  const writes = [];
  const read = name => {
    const archive = archives.find(item => item.name === name);
    if (archive === archives[2]) throw new Error("HTTP 403");
    return metadata(archive);
  };
  await assert.rejects(publishDaily(archives, read, archive => writes.push(archive)), /HTTP 403/);
  assert.deepEqual(writes, []);
});

test("partial failure resumes in dependency order; subsequent retries publish nothing", async () => {
  const registry = new Map(archives.map(archive => [archive.name, metadata(archive)]));
  const writes = [];
  const read = name => registry.get(name);
  const publish = archive => {
    writes.push(archive.name);
    registry.set(archive.name, metadata(archive, true));
  };
  await assert.rejects(publishDaily(archives, read, archive => {
    if (archive === archives[1]) throw new Error("authorization failed");
    publish(archive);
  }), /authorization failed/);
  await publishDaily(archives, read, publish);
  await publishDaily(archives, read, publish);
  assert.deepEqual(writes, archives.map(archive => archive.name));
  for (const state of registry.values()) assert.equal(state["dist-tags"].latest, "0.1.0");
});

test("a delayed npm scan polls reads without uploading the tarball again", async () => {
  const [archive] = archives;
  let published = false;
  let waits = 0;
  let writes = 0;
  const read = () => metadata(archive, published && waits >= 3);
  await publishDaily([archive], read, () => { published = true; writes++; }, async () => { waits++; });
  assert.equal(waits, 3);
  assert.equal(writes, 1);
});

test("compareDailyVersions compares numeric semver and date components accurately", () => {
  assert.ok(compareDailyVersions("0.1.9-daily.20261231", "0.1.10-daily.20260101") < 0);
  assert.ok(compareDailyVersions("0.10.0-daily.20260101", "0.2.0-daily.20261231") > 0);
  assert.ok(compareDailyVersions("1.0.0-daily.20261202", "1.0.0-daily.20261201") > 0);
  assert.equal(compareDailyVersions("0.1.0-daily.20261201", "0.1.0-daily.20261201"), 0);
});

test("transient 5xx errors during post-publish polling are retried without re-uploading", async () => {
  const [archive] = archives;
  let published = false;
  let pollAttempt = 0;
  let writes = 0;
  const read = () => {
    if (!published) return metadata(archive, false);
    pollAttempt++;
    if (pollAttempt === 1) throw new Error("npm registry lookup for @loomind/core returned HTTP 502");
    if (pollAttempt === 2) throw new Error("npm registry lookup for @loomind/core returned HTTP 503");
    return metadata(archive, true);
  };
  await publishDaily([archive], read, () => { published = true; writes++; }, async () => {});
  assert.equal(writes, 1);
  assert.equal(pollAttempt, 3);
});

test("non-retryable 4xx errors during polling fail immediately", async () => {
  const [archive] = archives;
  let published = false;
  let waits = 0;
  const read = () => {
    if (!published) return metadata(archive, false);
    throw new Error("npm registry lookup for @loomind/core returned HTTP 403");
  };
  await assert.rejects(
    publishDaily([archive], read, () => { published = true; }, async () => { waits++; }),
    /HTTP 403/,
  );
  assert.equal(waits, 0);
});
