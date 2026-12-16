import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createLocalDirBackend, loadMcpDependencies } from "../loomind-mcp.mjs";
import { createLocalServer } from "./server.mjs";
import { startReviewer } from "./web.mjs";

const deps = await loadMcpDependencies();
const citation = { id: "q1", sourceName: "询价单", sourceKind: "text", locator: "表 1", quote: "试点采购 80 万元。", firstLine: 2, lastLine: 3 };
const edits = [
  { kind: "setTitle", targetTopicId: "root", title: "已决定" },
  { kind: "addChildren", targetTopicId: "root", items: [{ title: "试点", note: "核对交期", task: { status: "todo", owner: "陈静", priority: 2 },
    properties: [{ key: "预算", value: "80 万元" }], children: [{ title: "验收", children: [{ title: "归档" }] }] }] },
  { kind: "setProvenance", targetTopicId: "root", origin: "source", citations: [citation] },
];

async function fixture(context) {
  const dir = mkdtempSync(join(tmpdir(), "loomind-review-"));
  const clients = [];
  context.after(() => {
    for (const client of clients) client.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const open = (mode, options) => {
    const backend = createLocalDirBackend(dir, deps, mode);
    const server = createLocalServer(backend, deps, options);
    clients.push(server);
    const rpc = async (method, params) => {
      const reply = await server.handleRequest({ id: 1, method, params });
      assert.equal(reply.error, undefined, reply.error?.message);
      return reply.result;
    };
    const call = (name, args) => rpc("tools/call", { name: `loomind_${name}`, arguments: args });
    const tool = async (name, args) => {
      const result = await call(name, args);
      assert.ok(!result.isError, result.content[0].text);
      return JSON.parse(result.content[0].text);
    };
    return { backend, server, rpc, call, tool };
  };
  const owner = async () => {
    const desk = await startReviewer(createLocalDirBackend(dir, deps), deps);
    clients.push(desk);
    const { origin, hash } = new URL(desk.url);
    const headers = { origin, authorization: `Bearer ${hash.slice(1)}`, "content-type": "application/json" };
    const post = (body, overrides) => fetch(`${origin}/api`, { method: "POST", headers: { ...headers, ...overrides }, body: JSON.stringify(body) });
    const act = async (action, params) => {
      const response = await post({ action, ...params });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      return data;
    };
    return { act, post, origin, hash };
  };
  return { dir, open, owner, ...open() };
}

test("review mode returns an expiring read-only page, not the private desk or an MCP approval tool", async (context) => {
  const { rpc, call, tool, owner, dir } = await fixture(context);
  const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {} });
  assert.equal(init.protocolVersion, "2025-06-18");
  const list = await rpc("tools/list");
  assert.equal(list.tools.length, 8);
  assert.ok(list.tools.every((tool) => !tool._meta && !/approve|apply_commands|reply_review/.test(tool.name)));
  const map = await tool("create_map", { title: "</script><b>草稿</b>" });
  const path = join(dir, `${map.id}.loomind.json`);
  const original = readFileSync(path, "utf8");
  const input = { mapId: map.id, baseVersion: map.version, ops: edits };
  for (const name of ["apply_commands", "accept", "restore", "mark_reviewed"]) assert.equal((await call(name, input)).isError, true);
  assert.equal((await call("propose_changes", { ...input, approved: true })).isError, true);
  const proposed = await tool("propose_changes", input);
  assert.equal(proposed.status, "pending");
  assert.equal((await tool("propose_changes", input)).reviewId, proposed.reviewId);
  const page = await fetch(proposed.previewUrl);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("cache-control"), "no-store");
  const html = await page.text();
  assert.match(html, /"mode":"preview"/);
  assert.ok(!html.includes("</script><b>草稿"));
  assert.equal((await fetch(proposed.previewUrl, { method: "POST" })).status, 404);
  const { act, post, origin, hash } = await owner();
  assert.ok(!html.includes(hash.slice(1)) && !JSON.stringify(proposed).includes(origin));
  assert.equal((await post({ action: "list" }, { authorization: "" })).status, 403);
  assert.equal((await post({ action: "list" }, { origin: "https://example.com" })).status, 403);
  assert.equal((await post({ action: "list" }, { "content-type": "text/plain" })).status, 403);
  assert.equal((await act("list")).queue.length, 1);
  const reviewId = proposed.reviewId;
  const target = { mapId: map.id, reviewId, version: map.version };
  const none = await act("view", { ...target, selected: [] });
  assert.ok(!none.confirmation && !none.proposed);
  await assert.rejects(act("accept", target), /过期/);
  assert.equal((await act("reject", target)).status, "rejected");
  assert.equal((await tool("review_status", { reviewId })).status, "rejected");
  assert.notEqual((await tool("propose_changes", input)).reviewId, reviewId);
  assert.equal(readFileSync(path, "utf8"), original);
});

test("the owner applies exactly the subset previewed, binds evidence and restores the previous bytes as a new version", async (context) => {
  const { tool, owner, open, dir } = await fixture(context);
  const { id: mapId, version: baseVersion } = await tool("create_map", { title: "采购决策" });
  const path = join(dir, `${mapId}.loomind.json`);
  const { reviewId } = await tool("propose_changes", { mapId, baseVersion, ops: edits });
  const { act } = await owner();
  const target = { mapId, reviewId, version: baseVersion };
  for (const selected of [[2, 1], [1, 1], [-1], [3], ["1"]]) await assert.rejects(act("view", { ...target, selected }), /selection/);
  const view = await act("view", { ...target, selected: [1, 2] });
  assert.equal(view.current.nodes.length, 1);
  assert.equal(view.proposed.nodes.length, 4);
  assert.equal(view.proposed.coverage.unbound, 1);
  assert.deepEqual(view.changes[2].citationChanges.added, [citation]);
  const ticket = { ...target, confirmation: view.confirmation };
  await assert.rejects(act("accept", { ...ticket, reviewId: "other" }), /过期/);
  const applied = await act("accept", { ...ticket, selected: [0] });
  assert.deepEqual(applied.selected, [1, 2]);
  assert.equal(applied.revision, 2);
  await assert.rejects(act("accept", ticket), /过期/);
  await assert.rejects(act("reject", target), /Already applied/);
  const restarted = open("read-only");
  assert.deepEqual(await restarted.tool("review_status", { reviewId }), applied);
  const saved = await restarted.tool("read_map", { mapId, includeDocument: true });
  assert.equal(saved.version, applied.version);
  assert.equal(saved.outline.outline.title, "采购决策");
  const [child] = saved.document.sheets[0].rootTopic.children;
  assert.equal(child.id, view.proposed.nodes[1].id);
  assert.equal(child.children[0].children[0].id, view.proposed.nodes[3].id);
  assert.equal(child.properties[0].value, "80 万元");
  assert.equal(child.task.owner, "陈静");
  assert.equal(child.note.text, "核对交期");
  const bound = await act("evidence", { mapId, sheetId: saved.sheetId, topicId: "root", version: saved.version });
  const reviewed = readFileSync(path, "utf8");
  const focus = async () => (await restarted.tool("read_map", { mapId, focusTopicId: "root" })).focus;
  assert.equal((await focus()).status, "reviewed");
  assert.deepEqual((await focus()).citations, [citation]);
  const proposal = await tool("propose_changes", { mapId, baseVersion: bound.version, ops: [edits[0]] });
  const changed = await act("view", { mapId, reviewId: proposal.reviewId });
  assert.equal(changed.proposed.coverage.stale, 1);
  const renamed = await act("accept", { mapId, reviewId: proposal.reviewId, confirmation: changed.confirmation, version: bound.version });
  assert.equal((await focus()).status, "stale");
  const restored = await act("restore", { mapId, version: renamed.version });
  assert.equal(restored.revision, 5);
  assert.notEqual(restored.version, bound.version);
  assert.equal(readFileSync(path, "utf8"), reviewed);
  assert.equal((await focus()).status, "reviewed");
  const memo = await tool("export_brief", { mapId, kind: "decision-memo", locale: "zh" });
  assert.equal(memo.fingerprint, (await act("view", { mapId })).fingerprint);
  assert.equal(memo.evidence.reviewed, 1);
  assert.match(memo.markdown, /试点/);
});

test("stale proposals, concurrent desks and external file edits never overwrite the new head", async (context) => {
  const { tool, owner, dir } = await fixture(context);
  const { id: mapId, version: baseVersion } = await tool("create_map", { title: "并发审阅" });
  const { reviewId } = await tool("propose_changes", { mapId, baseVersion, ops: edits });
  const target = { mapId, reviewId, version: baseVersion };
  const first = await owner();
  const second = await owner();
  const firstPlan = await first.act("view", { ...target, selected: [0] });
  const secondPlan = await second.act("view", { ...target, selected: [1] });
  const applied = await first.act("accept", { ...target, confirmation: firstPlan.confirmation });
  await assert.rejects(second.act("accept", { ...target, confirmation: secondPlan.confirmation }), /Version conflict/);
  assert.deepEqual((await tool("review_status", { reviewId })).selected, [0]);
  const later = await tool("propose_changes", { mapId, baseVersion: applied.version, ops: [edits[1]] });
  const check = { mapId, reviewId: later.reviewId, version: applied.version };
  const plan = await first.act("view", check);
  const file = join(dir, `${mapId}.loomind.json`);
  const external = readFileSync(file, "utf8").replace("已决定", "外部更新");
  writeFileSync(file, external);
  await assert.rejects(first.act("accept", { ...check, confirmation: plan.confirmation }), /Version conflict/);
  await assert.rejects(first.act("restore", check), /Version conflict/);
  assert.equal((await tool("review_status", { reviewId: later.reviewId })).status, "stale");
  const stale = await first.act("view", check);
  assert.ok(!stale.confirmation && !stale.canRestore);
  await assert.rejects(first.act("restore", { mapId, version: stale.version }), /recovery copy/);
  assert.equal(readFileSync(file, "utf8"), external);
  renameSync(file, join(dir, "moved.loomind.json"));
  const missing = await tool("review_status", { reviewId: later.reviewId });
  assert.equal(missing.status, "stale");
  assert.match(missing.readError, /Unknown local map/);
  assert.equal((await first.act("reject", check)).status, "rejected");
  assert.equal((await first.act("list")).queue.length, 0);
});

test("an interrupted rename resumes from the exact prepared copy, including generated child IDs", async (context) => {
  const { dir, tool, owner } = await fixture(context);
  const { id: mapId, version } = await tool("create_map", { title: "恢复测试" });
  const { reviewId } = await tool("propose_changes", { mapId, baseVersion: version, ops: edits });
  const target = { mapId, reviewId, version };
  const file = join(dir, `${mapId}.loomind.json`);
  const original = readFileSync(file, "utf8");
  const { act } = await owner();
  const { confirmation } = await act("view", { ...target, selected: [1] });
  await act("accept", { ...target, confirmation });
  const applied = readFileSync(file, "utf8");
  const db = new DatabaseSync(join(dir, ".loomind", "reviews.sqlite"));
  try {
    db.prepare("UPDATE reviews SET status = 'prepared' WHERE id = ?").run(reviewId);
  } finally { db.close(); }
  assert.equal((await tool("review_status", { reviewId })).status, "applied");
  assert.equal((await act("list")).queue.length, 0);
  writeFileSync(file, original);
  const restarted = await owner();
  const preview = await restarted.act("view", { ...target, selected: [0] });
  assert.equal(preview.review.status, "prepared");
  assert.deepEqual(preview.selected, [1]);
  assert.equal(preview.proposed.nodes[1].id, JSON.parse(applied).sheets[0].rootTopic.children[0].id);
  await restarted.act("accept", { ...target, confirmation: preview.confirmation });
  assert.equal(readFileSync(file, "utf8"), applied);
});

test("Apps negotiation is explicit and does not expose the private desk; unnegotiated hosts retain text and resources", async (context) => {
  const { rpc, tool, call, open, dir } = await fixture(context);
  const { id } = await tool("create_map", { title: "季度目标", outlineMarkdown: "- 成本\n- 范围" });
  const mapId = "预算 决策 #2";
  renameSync(join(dir, `${id}.loomind.json`), join(dir, `${mapId}.loomind.json`));
  writeFileSync(join(dir, "错误.loomind.json"), "not JSON");
  const resources = (await rpc("resources/list")).resources;
  assert.deepEqual(resources.map((entry) => entry.uri), [`loomind://maps/${encodeURIComponent(mapId)}`]);
  const { contents } = await rpc("resources/read", { uri: resources[0].uri });
  assert.equal(JSON.parse(contents[0].text).outline.title, "季度目标");
  const search = await tool("search_knowledge", { query: "成本" });
  assert.equal(search.results[0].mapId, mapId);
  assert.equal(search.skipped[0].id, "错误");
  const mimeType = "text/html;profile=mcp-app";
  await rpc("initialize", { protocolVersion: "2025-11-25", capabilities: { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: [mimeType] } } } });
  const { tools } = await rpc("tools/list");
  const ui = tools.find((tool) => tool.name === "loomind_show_map")._meta.ui;
  assert.equal(tools.find((tool) => tool.name === "loomind_propose_changes")._meta.ui.resourceUri, ui.resourceUri);
  assert.ok((await rpc("resources/list")).resources.some((item) => item.uri === ui.resourceUri));
  const app = (await rpc("resources/read", { uri: ui.resourceUri })).contents[0];
  assert.equal(app.mimeType, mimeType);
  assert.match(app.text, /ui\/notifications\/tool-result/);
  const result = await call("show_map", { mapId, focusTopicId: "md-root" });
  assert.equal(result.structuredContent.previewUrl, undefined);
  const view = result._meta["loomind/view"];
  assert.ok(view.current.svg.startsWith("<svg"));
  assert.equal(view.focusTopicId, "md-root");
  assert.equal(view.confirmation, undefined);
  assert.ok(!result.content[0].text.includes("<svg"));
  const readonly = open("read-only", { preview: false });
  assert.deepEqual((await readonly.rpc("tools/list")).tools.map((item) => item.name).sort(),
    ["loomind_export_brief", "loomind_list_maps", "loomind_read_map", "loomind_review_status", "loomind_search_knowledge", "loomind_show_map"]);
  for (const name of ["apply_commands", "propose_changes", "create_map"]) assert.equal((await readonly.call(name, { title: "禁止" })).isError, true);
  assert.equal((await readonly.tool("show_map", { mapId })).previewUrl, undefined);
  assert.equal(readdirSync(dir).length, 2);
});

test("stateless discovery checks each request's version and Apps capability without changing legacy sessions", async (context) => {
  const { rpc, server, tool } = await fixture(context);
  const versionKey = "io.modelcontextprotocol/protocolVersion";
  const clientKey = "io.modelcontextprotocol/clientCapabilities";
  const serverKey = "io.modelcontextprotocol/serverInfo";
  const text = { [versionKey]: "2026-07-28", [clientKey]: {} };
  const apps = { ...text, [clientKey]: { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } } };
  const info = await rpc("server/discover", { _meta: apps });
  assert.equal(info.resultType, "complete");
  assert.deepEqual(info.supportedVersions, [text[versionKey]]);
  assert.equal(info._meta[versionKey], text[versionKey]);
  assert.equal(info._meta[serverKey].name, "loomind-mcp");
  const legacy = await rpc("tools/list");
  assert.equal(legacy.ttlMs, undefined);
  assert.equal(legacy.cacheScope, undefined);
  const resources = await rpc("resources/list", { _meta: apps });
  const templates = await rpc("resources/templates/list", { _meta: apps });
  assert.deepEqual(templates.resourceTemplates, []);
  const page = await rpc("resources/read", { _meta: apps, uri: resources.resources[0].uri });
  for (const result of [info, await rpc("tools/list", { _meta: apps }), resources, templates, page]) {
    assert.equal(result.ttlMs, 0);
    assert.equal(result.cacheScope, "private");
  }
  const { id: mapId } = await tool("create_map", { title: "逐请求协商" });
  const params = { name: "loomind_show_map", arguments: { mapId } };
  const view = await rpc("tools/call", { ...params, _meta: apps });
  assert.equal(view._meta["loomind/view"].id, mapId);
  assert.equal(view._meta[versionKey], text[versionKey]);
  assert.deepEqual(view._meta[serverKey], info._meta[serverKey]);
  assert.equal(view.ttlMs, undefined);
  assert.ok((await rpc("tools/call", { ...params, _meta: text })).structuredContent.previewUrl);
  assert.ok((await rpc("tools/call", params)).structuredContent.previewUrl);
  const invalid = async (_meta) => (await server.handleRequest({ id: 9, method: "server/discover", params: { _meta } })).error;
  assert.equal((await invalid({ [versionKey]: text[versionKey] })).code, -32600);
  const unsupported = await invalid({ ...apps, [versionKey]: "unsupported" });
  assert.equal(unsupported.code, -32022);
  assert.deepEqual(unsupported.data, { supported: [text[versionKey]], requested: "unsupported" });
});

test("rejects partial, ambiguous, truncated and unsupported edits as a whole", async (context) => {
  const { tool, call, dir } = await fixture(context);
  const { id: mapId, version: baseVersion } = await tool("create_map", { title: "不可部分修改" });
  for (const ops of [[], Array(25).fill(edits[1]), [edits[0], { ...edits[2], targetTopicId: "unknown" }], [edits[0], edits[0]],
    [{ ...edits[0], title: "不可部分修改" }], [{ ...edits[0], title: "长".repeat(121) }], [{ ...edits[0], unknown: {} }],
    [{ ...edits[1], items: Array(11).fill({ title: "多余" }) }], [{ ...edits[2], citations: [citation, citation] }],
    [{ ...edits[2], evidenceBinding: { kind: "reviewed" } }], [{ ...edits[2], citations: [{ ...citation, quote: "长".repeat(2001) }] }],
    [{ ...edits[1], items: [{ title: "层 1", children: edits[1].items }] }],
    [{ kind: "setProperties", targetTopicId: "root", properties: [{ key: "Cost", value: "1" }, { key: "COST", value: "2" }] }]]) {
    assert.equal((await call("propose_changes", { mapId, baseVersion, ops })).isError, true);
  }
  assert.equal((await call("propose_changes", { mapId, ops: edits })).isError, true);
  assert.equal((await tool("read_map", { mapId })).version, baseVersion);
  assert.deepEqual(readdirSync(dir), [`${mapId}.loomind.json`]);
  const file = join(dir, `${mapId}.loomind.json`);
  const extended = JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), futureData: "keep me" });
  writeFileSync(file, extended);
  const current = await tool("read_map", { mapId });
  assert.notEqual(current.version, baseVersion);
  const result = await call("propose_changes", { mapId, baseVersion: current.version, ops: edits });
  assert.ok(result.isError && result.content[0].text.includes("unsupported data"));
  assert.equal(readFileSync(file, "utf8"), extended);
});

test("normalizes legitimate source URLs without accepting an unchanged operation in a mixed batch", async (context) => {
  const { tool, call, owner } = await fixture(context);
  const { id: mapId, version: baseVersion } = await tool("create_map", { title: "证据" });
  const note = { kind: "setNote", targetTopicId: "root", markdown: "已有备注" };
  const source = { ...edits[2], citations: [{ ...citation, sourceKind: "web", url: "https://example.com" }] };
  const { reviewId } = await tool("propose_changes", { mapId, baseVersion, ops: [source, note] });
  const { act } = await owner();
  const { confirmation } = await act("view", { mapId, reviewId });
  const { version } = await act("accept", { mapId, reviewId, version: baseVersion, confirmation });
  const saved = await tool("read_map", { mapId, focusTopicId: "root" });
  assert.equal(saved.focus.citations[0].url, "https://example.com/");
  for (const ops of [[note, edits[1]], [edits[1], note]]) {
    const failed = await call("propose_changes", { mapId, baseVersion: version, ops });
    assert.ok(failed.isError && failed.content[0].text.includes("no change"));
  }
  assert.equal((await act("list")).queue.length, 0);
});

test("direct mode explicitly exposes all supported operations, preserves nested fields and restarts with the same version", async (context) => {
  const { open, dir, backend } = await fixture(context);
  const { tool, rpc } = open("direct");
  const map = await tool("create_map", { title: "方案", outlineMarkdown: "- 成本\n- 人力" });
  const { outline } = (await tool("read_map", { mapId: map.id })).outline;
  const [cost, staff] = outline.children;
  const targetTopicId = cost.id;
  const ops = [
    { kind: "setNote", targetTopicId, markdown: "完整备注".repeat(200) },
    { kind: "setProperties", targetTopicId, properties: [{ key: "费用", value: "80", kind: "number" }] },
    { ...edits[2], targetTopicId }, { ...edits[1], targetTopicId }, { ...edits[0], targetTopicId },
    { kind: "setImage", targetTopicId, image: { url: "https://example.com/chart.jpg", alt: "图示", pos: "left" } },
    { kind: "setSummary", targetTopicId: outline.id, title: "总结" },
    { kind: "setBoundary", targetTopicId: outline.id, title: "分组" },
    { kind: "setBranchStructure", targetTopicId, structure: "logic" },
    { kind: "arrangeRootBranches", targetTopicId: outline.id, left: [cost.id], right: [staff.id] },
    { kind: "setStyle", structure: "org", paletteId: "forest-calm" },
  ];
  const schema = (await rpc("tools/list")).tools.find((tool) => tool.name === "loomind_apply_commands").inputSchema;
  assert.deepEqual(schema.properties.ops.items.properties.kind.enum.sort(), ops.map((op) => op.kind).sort());
  const topChildProps = schema.properties.ops.items.properties.items.items.properties;
  assert.ok(topChildProps.properties);
  const nestedL1Props = topChildProps.children.items.properties;
  assert.ok(nestedL1Props.note && nestedL1Props.properties && nestedL1Props.task && nestedL1Props.citations && nestedL1Props.image);
  const nestedL2Props = nestedL1Props.children.items.properties;
  assert.ok(nestedL2Props.note && nestedL2Props.properties && nestedL2Props.task && nestedL2Props.citations && nestedL2Props.image);
  assert.equal(nestedL2Props.children, undefined);
  let version = map.version;
  for (const op of ops) {
    const result = await tool("apply_commands", { mapId: map.id, baseVersion: version, ops: [op] });
    assert.notEqual(result.version, version);
    version = result.version;
  }
  const saved = await open("read-only").tool("read_map", { mapId: map.id, focusTopicId: targetTopicId, includeDocument: true });
  assert.equal(saved.version, version);
  assert.equal(saved.revision, ops.length + 1);
  assert.equal(saved.focus.note, ops[0].markdown);
  assert.deepEqual(saved.focus.citations, [citation]);
  assert.equal(saved.outline.structure, "org");
  assert.equal(saved.document.sheets[0].summaries.length, 1);
  assert.ok(Object.values(saved.document.assets).every((asset) => asset.dataBase64 === ""));

  // Inline base64 assets render in Decision Desk SVG while external-only URLs remain omitted from <image href>
  const inlineMap = await tool("create_map", { title: "内嵌图片预览" });
  const inlinePath = join(dir, `${inlineMap.id}.loomind.json`);
  const inlineDoc = JSON.parse(readFileSync(inlinePath, "utf8"));
  const inlineSvgBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="24"><rect width="32" height="24" fill="blue"/></svg>');
  const { createHash } = await import("node:crypto");
  inlineDoc.assets["inline-svg"] = {
    resourceId: "inline-svg",
    mimeType: "image/svg+xml",
    width: 32,
    height: 24,
    sha256: createHash("sha256").update(inlineSvgBytes).digest("hex"),
    dataBase64: inlineSvgBytes.toString("base64"),
  };
  inlineDoc.sheets[0].rootTopic.image = { resourceId: "inline-svg", width: 32, height: 24, pos: "top" };
  writeFileSync(inlinePath, JSON.stringify(inlineDoc));
  const deskPreview = backend.preview(inlineMap.id);
  assert.match(deskPreview.view.current.svg, /data:image\/svg\+xml;base64,/);
});
