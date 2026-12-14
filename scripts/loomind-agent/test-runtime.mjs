import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const { unzipSync, strFromU8 } = createRequire(new URL("../../apps/web/package.json", import.meta.url))("fflate");

export function portableRuntime(context) {
  const cwd = mkdtempSync(join(tmpdir(), "loomind-portable-"));
  const script = join(cwd, "loomind-mcp.mjs");
  const dir = join(cwd, "本机 决策图");
  const children = [];
  context.after(async () => {
    await Promise.all(children.map(async (child) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const closed = once(child, "close");
      child.kill();
      await closed;
    }));
    rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
  });
  copyFileSync(new URL("../../dist/loomind-agent/loomind-mcp.mjs", import.meta.url), script);

  function start(args) {
    const child = spawn(process.execPath, [script, ...args, "--dir", dir], { cwd, windowsHide: true,
      env: { ...process.env, LOOMIND_API_URL: "", LOOMIND_API_TOKEN: "", LOOMIND_MCP_MODE: "review" } });
    children.push(child);
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
    let errors = "";
    child.stderr.on("data", (chunk) => { errors += chunk; });
    return { write: (value) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...value })}\n`), async next() {
      const timer = setTimeout(() => child.kill(), 20_000);
      try {
        const { value, done } = await lines.next();
        if (done) throw new Error(`Local process exited or timed out: ${errors}`);
        return value;
      } finally { clearTimeout(timer); }
    } };
  }

  async function client(apps = false) {
    const io = start([]);
    let requestId = 0;
    const rpc = async (method, params) => {
      io.write({ id: ++requestId, method, params });
      const response = JSON.parse(await io.next());
      assert.equal(response.id, requestId);
      assert.equal(response.error, undefined, response.error?.message);
      assert.ok(!response.result.isError, response.result.content?.[0]?.text);
      return response.result;
    };
    const capabilities = apps ? { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } } : {};
    await rpc("initialize", { protocolVersion: "2025-11-25", capabilities, clientInfo: { name: "loomind-test", version: "1" } });
    io.write({ method: "notifications/initialized" });
    const call = (name, args) => rpc("tools/call", { name: `loomind_${name}`, arguments: args });
    const tool = async (name, args) => JSON.parse((await call(name, args)).content[0].text);
    return { rpc, call, tool };
  }

  async function reviewUrl() {
    const io = start(["review"]);
    await io.next();
    await io.next();
    const url = new URL(await io.next());
    assert.equal(url.hostname, "127.0.0.1");
    assert.ok(url.hash.length > 32);
    return url;
  }

  return { script, dir, client, reviewUrl };
}

export async function proposePilot(tool) {
  const title = "下一季度采购决策";
  const { id: mapId } = await tool("create_map", { title, outlineMarkdown: `# ${title}
- 核心目标
  - 降低供应风险
  - 成本可控
- 方案 A · 延续现有合同
  - 预计 95 万元
- 方案 B · 试点新供应商
  - 预计 80 万元
- 待确认
  - 供应商资质
  - 验收周期` });
  const { version, outline, sheetId } = await tool("read_map", { mapId });
  const [, optionA, optionB] = outline.outline.children;
  const targetTopicId = optionB.id;
  const proposal = await tool("propose_changes", { mapId, baseVersion: version, ops: [
    { kind: "setTitle", targetTopicId: optionA.id, title: "方案 A · 暂缓续约" },
    { kind: "addChildren", targetTopicId, items: [{ title: "试点周期 6 周", task: "todo", properties: [{ key: "负责人", value: "陈静" }] }] },
    { kind: "setProvenance", targetTopicId, origin: "source", citations: [{ id: "quotation", sourceName: "询价单 · 华东区", sourceKind: "text",
      locator: "第 2 项", quote: "本批次试点采购金额预计为 80 万元。" }] },
  ] });
  return { ...proposal, sheetId, targetTopicId, mapId, version };
}

export function checkBundle(bytes, memo) {
  const files = unzipSync(bytes);
  assert.deepEqual(Object.keys(files).sort(), ["decision-memo.md", "decision.loomind.json", "decision.pptx", "evidence.json"]);
  const report = JSON.parse(strFromU8(files["evidence.json"]));
  assert.equal(report.version, memo.version);
  assert.equal(report.fingerprint, memo.fingerprint);
  assert.deepEqual(report.evidence.coverage, memo.evidence);
  const markdown = strFromU8(files["decision-memo.md"]);
  assert.ok(markdown.includes(report.fingerprint) && markdown.includes("试点周期 6 周"));
  const deck = unzipSync(files["decision.pptx"]);
  const notes = Object.keys(deck).filter((name) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(name));
  assert.ok(notes.some((name) => strFromU8(deck[name]).includes(report.fingerprint)));
  assert.ok(Object.keys(deck).some((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name) && strFromU8(deck[name]).includes("<a:t>")));
  return strFromU8(files["decision.loomind.json"]);
}
