import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { checkBundle, portableRuntime, proposePilot } from "./test-runtime.mjs";

test("a single file outside the checkout serves stdio, accepts a human decision and exports one native, Memo, evidence and PPTX snapshot", async (context) => {
  execFileSync(process.execPath, ["apps/web/scripts/build-local-agent.mjs"], { timeout: 120_000 });
  const runtime = portableRuntime(context);
  const bundle = readFileSync(runtime.script, "utf8");
  for (const [, specifier] of bundle.matchAll(/^import .*? from ["'](.*?)["']/gm)) assert.ok(isBuiltin(specifier), specifier);
  const config = JSON.parse(execFileSync(process.execPath, [runtime.script, "config", "--dir", runtime.dir, "--mode", "read-only", "--no-preview"], { encoding: "utf8" }));
  assert.deepEqual(config.mcpServers.loomind, { command: process.execPath, args: [runtime.script, "--dir", runtime.dir, "--mode", "read-only", "--no-preview"] });
  const env = { ...process.env, LOOMIND_API_URL: "https://example.invalid", LOOMIND_API_TOKEN: "", LOOMIND_MCP_MODE: "" };
  const incomplete = spawnSync(process.execPath, [runtime.script], { env, encoding: "utf8", input: "" });
  assert.notEqual(incomplete.status, 0);
  assert.match(incomplete.stderr, /both remote variables/);
  const resolved = spawnSync(process.execPath, [runtime.script, "--dir", runtime.dir], { env, encoding: "utf8", input: "" });
  assert.equal(resolved.status, 0, resolved.stderr);
  const { tool } = await runtime.client();
  const { origin, hash } = await runtime.reviewUrl();
  const act = async (action, args) => {
    const response = await fetch(`${origin}/api`, { method: "POST", body: JSON.stringify({ action, ...args }),
      headers: { origin, authorization: `Bearer ${hash.slice(1)}`, "content-type": "application/json" } });
    if (!response.ok) throw new Error(await response.text());
    return action === "download" ? new Uint8Array(await response.arrayBuffer()) : response.json();
  };
  const { mapId, sheetId, reviewId, version, previewUrl } = await proposePilot(tool);
  assert.notEqual(new URL(previewUrl).origin, origin);
  assert.equal((await fetch(previewUrl)).status, 200);
  const { confirmation } = await act("view", { mapId, reviewId, selected: [1, 2] });
  const applied = await act("accept", { mapId, reviewId, version, confirmation });
  assert.deepEqual(await tool("review_status", { reviewId }), applied);
  const memo = await tool("export_brief", { mapId, kind: "decision-memo", locale: "zh" });
  const bytes = await act("download", { mapId, sheetId, version: applied.version });
  assert.equal(checkBundle(bytes, memo), readFileSync(join(runtime.dir, `${mapId}.loomind.json`), "utf8"));
});
