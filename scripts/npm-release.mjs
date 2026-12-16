import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

export const packageIds = ["core", "ai", "editor"];
const registry = "https://registry.npmjs.org/";
const repository = "git+https://github.com/Xiejiayun/loomind.git";
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const daily = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-daily\.(\d{8})$/;

export function prepareVersion(root, mode, startedAt) {
  assert.ok(["bootstrap", "stage-initial", "preview", "publish"].includes(mode), `Unknown release mode: ${mode}`);
  const manifests = packageIds.map(id => {
    const file = join(root, "packages", id, "package.json");
    const manifest = JSON.parse(readFileSync(file, "utf8"));
    assert.equal(manifest.name, `@loomind/${id}`);
    assert.ok(!manifest.private && stable.test(manifest.version), `Invalid release manifest: ${file}`);
    return { file, manifest };
  });
  const base = manifests[0].manifest.version;
  assert.ok(manifests.every(({ manifest }) => manifest.version === base), "SDK base versions must match");
  if (mode === "bootstrap" || mode === "stage-initial") return base;
  const date = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date(startedAt)).replaceAll("-", "");
  const version = `${base}-daily.${date}`;
  for (const { file, manifest } of manifests) {
    manifest.version = version;
    writeFileSync(file, JSON.stringify(manifest, null, 2) + "\n");
  }
  return version;
}

export function inspectArchives(directory, version) {
  assert.ok(stable.test(version) || daily.test(version), `Invalid release version: ${version}`);
  return packageIds.map((id, index) => {
    const name = `@loomind/${id}`;
    const file = resolve(directory, `loomind-${id}-${version}.tgz`);
    const manifest = JSON.parse(execFileSync("tar", ["-xOzf", file, "package/package.json"], { encoding: "utf8" }));
    assert.equal(manifest.name, name);
    assert.equal(manifest.version, version);
    assert.equal(manifest.license, "SEE LICENSE IN LICENSE");
    assert.ok(!manifest.private && !manifest.publishConfig?.registry);
    assert.equal(manifest.repository.url, repository);
    assert.equal(manifest.repository.directory, `packages/${id}`);
    const manifestDeps = manifest.dependencies ?? {};
    for (const [dep, spec] of Object.entries(manifestDeps)) {
      assert.ok(!dep.startsWith("@mindmap/") && !/^(?:workspace|file|link):/.test(spec), `${name} contains a local dependency: ${dep}@${spec}`);
    }
    const dependencies = Object.fromEntries(packageIds.slice(0, index).map(sibling => [`@loomind/${sibling}`, version]));
    assert.deepEqual(Object.fromEntries(Object.entries(manifestDeps).filter(([dep]) => dep.startsWith("@loomind/"))), dependencies);
    const integrity = "sha512-" + createHash("sha512").update(readFileSync(file)).digest("base64");
    return { name, version, file, dependencies, integrity };
  });
}

export function compareDailyVersions(a, b) {
  const ma = daily.exec(a);
  const mb = daily.exec(b);
  assert.ok(ma && mb, `Expected daily semver versions, got "${a}" and "${b}"`);
  const pa = [Number(ma[1]), Number(ma[2]), Number(ma[3]), Number(ma[4])];
  const pb = [Number(mb[1]), Number(mb[2]), Number(mb[3]), Number(mb[4])];
  for (let i = 0; i < pa.length; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

class RegistryHttpError extends Error {
  constructor(name, status) {
    super(`npm registry lookup for ${name} returned HTTP ${status}`);
    this.status = status;
  }
}

function isRetryableRegistryError(error) {
  if (error instanceof RegistryHttpError) {
    return error.status === 429 || error.status >= 500;
  }
  if (error && typeof error === "object") {
    const status = Number(error.status);
    if (status === 429 || status >= 500) return true;
    const name = String(error.name ?? "");
    if (name === "TimeoutError" || name === "AbortError" || name === "TypeError") return true;
  }
  const msg = String(error instanceof Error ? error.message : error ?? "");
  return /\bHTTP (?:429|5\d\d)\b|ECONNRESET|ETIMEDOUT|ENOTFOUND|fetch failed/i.test(msg);
}

async function readRegistry(name) {
  const response = await fetch(new URL(name.replace("/", "%2f"), registry), {
    headers: { Accept: "application/json" }, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000),
  });
  if (response.status === 404) throw new Error(`${name} does not exist on npm. Finish the one-time bootstrap first.`);
  if (!response.ok) throw new RegistryHttpError(name, response.status);
  return response.json();
}

export function needsPublish(archive, metadata) {
  const { name, version, integrity, dependencies } = archive;
  assert.ok(daily.test(version), "Automated publishing only accepts daily versions");
  assert.equal(metadata.name, name);
  const tagged = metadata["dist-tags"].daily;
  if (tagged && (!daily.test(tagged) || compareDailyVersions(tagged, version) > 0)) {
    throw new Error(`Refusing to move ${name}@daily from ${tagged} to ${version}`);
  }
  const existing = metadata.versions[version];
  if (!existing) {
    assert.notEqual(tagged, version, `${name}@daily points to a missing version`);
    return true;
  }
  assert.equal(existing.dist.integrity, integrity, `${name}@${version} already exists with different bytes`);
  assert.ok(existing.dist.attestations?.provenance?.predicateType, `${name}@${version} has no npm provenance`);
  for (const [sibling, expected] of Object.entries(dependencies)) assert.equal(existing.dependencies?.[sibling], expected);
  assert.equal(tagged, version, `${name}@${version} exists but its daily tag does not match`);
  return false;
}

function upload(archive) {
  execFileSync("npm", ["publish", archive.file, "--registry", registry, "--tag", "daily", "--access", "public", "--provenance", "--ignore-scripts"], { stdio: "inherit" });
}

export async function publishDaily(archives, read = readRegistry, publish = upload, wait = delay) {
  const pending = await Promise.all(archives.map(async archive => needsPublish(archive, await read(archive.name))));
  for (const [index, archive] of archives.entries()) {
    if (pending[index]) {
      await publish(archive);
      const deadline = Date.now() + 20 * 60_000;
      console.log(`Waiting for npm to scan ${archive.name}@${archive.version}`);
      for (;;) {
        let metadata;
        try {
          metadata = await read(archive.name);
        } catch (error) {
          if (!isRetryableRegistryError(error) || Date.now() >= deadline) throw error;
          console.warn(`Transient registry error while polling ${archive.name}@${archive.version}: ${error instanceof Error ? error.message : String(error)}`);
          await wait(20_000);
          continue;
        }
        const existing = metadata.versions[archive.version];
        if (existing) assert.equal(existing.dist.integrity, archive.integrity, `${archive.name} integrity mismatch`);
        if (existing?.dist.attestations?.provenance && metadata["dist-tags"].daily === archive.version) {
          assert.equal(needsPublish(archive, metadata), false);
          break;
        }
        if (Date.now() >= deadline) throw new Error(`Not yet verified: ${archive.name}@${archive.version}. Check npm scan status before rerunning.`);
        await wait(20_000);
      }
    }
    console.log(`Verified ${archive.name}@${archive.version}: daily tag, exact dependencies, integrity and provenance`);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [command, argument, timestamp] = process.argv.slice(2);
  if (command === "prepare") console.log(prepareVersion(process.cwd(), argument, timestamp));
  else if (command === "verify" || command === "publish") {
    const archives = inspectArchives("dist/packages", argument);
    if (command === "publish") {
      assert.equal(process.env.GITHUB_REPOSITORY, "Xiejiayun/loomind");
      assert.equal(process.env.GITHUB_REF, "refs/heads/main");
      assert.ok(process.env.ACTIONS_ID_TOKEN_REQUEST_URL, "Publish requires a GitHub Actions OIDC job");
      await publishDaily(archives);
    } else for (const archive of archives) console.log(`${archive.name}@${archive.version} ${archive.integrity}`);
  } else throw new Error("Expected prepare, verify or publish");
}
