import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assertBuildOnlyPackHooks, cleanSdkDistDirs } from "./build-ci.mjs";

const manifest = {
  name: "@loomind/test",
  scripts: { build: "tsc -p tsconfig.build.json", prepack: "node --run build" },
};

test("allows the existing build-only SDK pack lifecycle", () => {
  assert.doesNotThrow(() => assertBuildOnlyPackHooks(manifest));
});

for (const [name, scripts] of [
  ["a package without scripts", undefined],
  ["a missing build", { prepack: "node --run build" }],
  ["a missing prepack", { build: "tsc" }],
  ["additional prepack work", { ...manifest.scripts, prepack: "node --run build && node generate.mjs" }],
  ["a prepare hook", { ...manifest.scripts, prepare: "node generate.mjs" }],
  ["a postpack hook", { ...manifest.scripts, postpack: "node validate.mjs" }],
  ["a prepublish hook", { ...manifest.scripts, prepublish: "node validate.mjs" }],
  ["a prepublishOnly hook", { ...manifest.scripts, prepublishOnly: "node validate.mjs" }],
]) {
  test(`refuses to skip ${name}`, () => {
    assert.throws(() => assertBuildOnlyPackHooks({ ...manifest, scripts }), /CI packing can only skip/);
  });
}

test("cleanSdkDistDirs removes stale package dist and dist/packages outputs only", (context) => {
  const root = mkdtempSync(join(tmpdir(), "loomind-clean-dist-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "packages", "core", "dist"), { recursive: true });
  mkdirSync(join(root, "packages", "core", "src"), { recursive: true });
  mkdirSync(join(root, "dist", "packages"), { recursive: true });
  writeFileSync(join(root, "packages", "core", "dist", "stale.js"), "");
  writeFileSync(join(root, "packages", "core", "src", "index.ts"), "");
  writeFileSync(join(root, "dist", "packages", "old.tgz"), "");

  cleanSdkDistDirs(root);

  assert.equal(existsSync(join(root, "packages", "core", "dist")), false);
  assert.equal(existsSync(join(root, "dist", "packages")), false);
  assert.equal(existsSync(join(root, "packages", "core", "src", "index.ts")), true);
});
