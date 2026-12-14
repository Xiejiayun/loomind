import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createLocalDirBackend, createSerializedLineHandler, loadMcpDependencies, processJsonRpcLine } from "./loomind-mcp.mjs";
import "./loomind-agent/decisions.test.mjs";
import "./loomind-agent/portable.test.mjs";

test("processJsonRpcLine preserves request id on internal errors and uses -32700 only for parse errors", async () => {
  const fakeServer = {
    async handleRequest(req) {
      if (req.method === "boom") throw new Error("unexpected failure");
      return { jsonrpc: "2.0", id: req.id ?? null, result: { ok: true } };
    },
  };

  const parseErr = await processJsonRpcLine(fakeServer, "{not valid json");
  assert.equal(parseErr.id, null);
  assert.equal(parseErr.error.code, -32700);

  const invalidReq = await processJsonRpcLine(fakeServer, JSON.stringify({ jsonrpc: "2.0", id: 7 }));
  assert.equal(invalidReq.id, 7);
  assert.equal(invalidReq.error.code, -32600);

  const internalErr = await processJsonRpcLine(fakeServer, JSON.stringify({ jsonrpc: "2.0", id: "req-9", method: "boom" }));
  assert.equal(internalErr.id, "req-9");
  assert.equal(internalErr.error.code, -32603);
  assert.match(internalErr.error.message, /unexpected failure/);
});

test("createSerializedLineHandler executes pipelined async requests strictly in order", async () => {
  const order = [];
  const outputs = [];
  const fakeServer = {
    async handleRequest(req) {
      order.push(`start:${req.id}`);
      await new Promise((resolve) => setTimeout(resolve, req.id === 1 ? 30 : 5));
      order.push(`end:${req.id}`);
      return { jsonrpc: "2.0", id: req.id, result: { id: req.id } };
    },
  };

  const handleLine = createSerializedLineHandler(fakeServer, (line) => outputs.push(JSON.parse(line)));
  const p1 = handleLine(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "op" }));
  const p2 = handleLine(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "op" }));
  await Promise.all([p1, p2]);

  assert.deepEqual(order, ["start:1", "end:1", "start:2", "end:2"]);
  assert.deepEqual(outputs.map((o) => o.id), [1, 2]);
});

test("createLocalDirBackend rejects path traversal/dot mapIds, increments revisions, and writes atomically", async (context) => {
  const dir = mkdtempSync(join(tmpdir(), "loomind-mcp-unit-"));
  const deps = await loadMcpDependencies();
  const backend = createLocalDirBackend(dir, deps, "direct");
  context.after(() => {
    backend.store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  for (const badId of ["", ".", "..", "../secret", "foo/bar", "foo:bar", ".hidden"]) {
    await assert.rejects(backend.readMap(badId), /Invalid mapId/);
  }

  const created = await backend.createMap({
    title: "Atomic Map",
    outlineMarkdown: "# Atomic Map\n- Branch A",
    structure: "brace",
  });
  assert.equal(created.revision, 1);

  const read1 = await backend.readMap(created.id);
  const rootId = read1.document.sheets[0].rootTopic.id;
  assert.equal(read1.document.sheets[0].title, "Atomic Map");
  assert.equal(read1.document.sheets[0].structure, "brace");

  const r2 = await backend.applyCommands(created.id, [
    { kind: "addChildren", targetTopicId: rootId, items: [{ title: "Child 1" }] },
  ], read1.version);
  const r3 = await backend.applyCommands(created.id, [
    { kind: "addChildren", targetTopicId: rootId, items: [{ title: "Child 2" }] },
  ], r2.version);
  assert.equal(r2.revision, 2);
  assert.equal(r3.revision, 3);

  // No leftover .tmp files remain after atomic rename
  assert.deepEqual(readdirSync(dir).sort(), [".loomind", `${created.id}.loomind.json`]);
  assert.deepEqual(readdirSync(join(dir, ".loomind")), ["reviews.sqlite"]);
  await assert.rejects(backend.applyCommands(created.id, [{ kind: "setTitle", targetTopicId: rootId, title: "Stale" }], r2.version), /Version conflict/);
});

test("scripts/loomind-mcp.mjs starts cleanly over stdio JSON-RPC", async (context) => {
  await loadMcpDependencies();
  const dir = mkdtempSync(join(tmpdir(), "loomind-mcp-cli-"));
  context.after(() => rmSync(dir, { recursive: true, force: true }));

  const input = [
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
  ].join("\n") + "\n";

  const result = spawnSync(process.execPath, ["scripts/loomind-mcp.mjs"], {
    input,
    env: { ...process.env, LOOMIND_LOCAL_DIR: dir, LOOMIND_API_URL: "", LOOMIND_API_TOKEN: "", LOOMIND_MCP_MODE: "review" },
    encoding: "utf8",
    timeout: 15_000,
  });

  assert.equal(result.status, 0, result.stderr);
  const responses = result.stdout.trim().split(/\r?\n/).map((line) => JSON.parse(line));
  assert.equal(responses.length, 2);
  assert.equal(responses[0].result.serverInfo.name, "loomind-mcp");
  assert.ok(Array.isArray(responses[1].result.tools) && responses[1].result.tools.length > 0);
});
