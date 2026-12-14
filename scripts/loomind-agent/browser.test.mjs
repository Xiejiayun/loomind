import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium, expect, webkit } from "@playwright/test";
import { portableRuntime, proposePilot, checkBundle } from "./test-runtime.mjs";

const button = (page, name) => page.getByRole("button", { name, exact: true });
const save = async (page, name) => {
  mkdirSync(".tmp/local-agent", { recursive: true });
  await page.screenshot({ path: `.tmp/local-agent/${name}.png` });
};

async function graphReady(page) {
  await expect(page.locator("#graph img")).toBeVisible();
  await expect.poll(() => page.locator("#graph img").evaluate((image) => image.naturalWidth)).toBeGreaterThan(0);
  await expect(page.locator("#graph button").first()).toBeVisible();
}

async function checkApp(runtime, page, args) {
  const { rpc, call } = await runtime.client(true);
  const { tools } = await rpc("tools/list");
  const uri = tools.find((tool) => tool.name === "loomind_show_map")._meta.ui.resourceUri;
  const html = (await rpc("resources/read", { uri })).contents[0].text;
  const result = await call("show_map", args);
  await page.goto("about:blank");
  await page.evaluate(({ html, result }) => {
    const frame = globalThis.document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.style.cssText = "height:680px;width:100%;border:0";
    globalThis.addEventListener("message", (event) => {
      if (event.source !== frame.contentWindow) return;
      const { id, method, params } = event.data;
      const send = (message) => frame.contentWindow.postMessage({ jsonrpc: "2.0", ...message }, "*");
      if (method === "ui/initialize" && params.protocolVersion === "2026-01-26") {
        send({ id, result: { protocolVersion: params.protocolVersion, hostCapabilities: {}, hostInfo: { name: "test-host", version: "1" }, hostContext: {} } });
      } else if (method === "ui/notifications/initialized") {
        send({ method: "ui/notifications/tool-result", params: result });
      } else if (!method && id === 2) frame.dataset.closed = "yes";
    });
    frame.srcdoc = html;
    globalThis.document.body.append(frame);
  }, { html, result });
  const app = page.frameLocator("iframe");
  await graphReady(app);
  await expect(app.locator("#panel")).toContainText("新增引用");
  await button(app, "查看依据：方案 B · 试点新供应商").click();
  await expect(app.locator("blockquote")).toContainText("80 万元");
  await expect(app.getByRole("checkbox")).toHaveCount(0);
  await expect(button(app, "全部拒绝")).toHaveCount(0);
  await page.locator("iframe").evaluate((frame) => frame.contentWindow.postMessage({ jsonrpc: "2.0", id: 2, method: "ui/resource-teardown", params: { reason: "done" } }, "*"));
  await expect(page.locator("iframe")).toHaveAttribute("data-closed", "yes");
}

for (const engine of [chromium, webkit]) {
  test(`${engine.name()}: MCP Apps and local preview, human select/reject, evidence, export and recovery`, async (context) => {
    const runtime = portableRuntime(context);
    const { tool } = await runtime.client();
    const browser = await engine.launch();
    const page = await browser.newPage({ viewport: { width: 1360, height: 810 }, acceptDownloads: true });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => {
      if (/^https?:/.test(request.url()) && new URL(request.url()).hostname !== "127.0.0.1") errors.push("Unexpected external request");
    });
    const confirm = async (label) => {
      await button(page, label).click();
      await expect(page.locator("dialog")).not.toBeVisible();
    };
    try {
      const desk = await runtime.reviewUrl();
      await page.goto(desk.href);
      await expect(page.locator("#empty")).toContainText("等待第一张决策图");
      assert.equal(new URL(page.url()).hash, "");
      const { previewUrl, mapId, targetTopicId, reviewId } = await proposePilot(tool);
      await page.goto(previewUrl);
      await graphReady(page);
      await expect(page.getByRole("checkbox")).toHaveCount(0);
      await expect(button(page, "下载交付包")).toHaveCount(0);
      await checkApp(runtime, page, { mapId, reviewId });
      await page.goto(desk.href);
      await graphReady(page);
      await expect(page.getByRole("checkbox")).toHaveCount(3);
      await save(page, `${engine.name()}-proposal`);
      const zoom = await page.locator("#fit").textContent();
      await button(page, "放大").click();
      assert.notEqual(await page.locator("#fit").textContent(), zoom);
      await button(page, "适应画布").click();
      await expect(page.locator("#fit")).toHaveText(zoom);
      const child = button(page, "查看依据：试点周期 6 周");
      await button(page, "当前版本").click();
      await expect(child).toHaveCount(0);
      await button(page, "拟议版本").click();
      await expect(child).toHaveCount(1);
      await button(page, "清空").click();
      await expect(button(page, "采纳 0 项")).toBeDisabled();
      await button(page, "全选").click();
      await expect(button(page, "采纳 3 项")).toBeEnabled();
      await page.getByRole("checkbox").first().click();
      await button(page, "采纳 2 项").click();
      await expect(page.locator("dialog")).toContainText("其余 1 项拒绝");
      await confirm("取消");
      assert.equal((await tool("review_status", { reviewId })).status, "pending");
      await button(page, "采纳 2 项").click();
      await confirm("确认采纳");
      await expect(page.locator("#notice")).toContainText("已采纳 2 项");
      assert.deepEqual((await tool("review_status", { reviewId })).selected, [1, 2]);
      await expect(button(page, "查看依据：方案 A · 延续现有合同")).toHaveCount(1);
      await button(page, "查看依据：方案 B · 试点新供应商").click();
      await expect(page.locator("blockquote")).toContainText("80 万元");
      await button(page, "标记为已核对").click();
      await confirm("确认核对");
      await expect(page.locator("#notice")).toContainText("已记录人工核对");
      await expect(page.locator("#panel .tag")).toHaveText("已核对");
      await save(page, `${engine.name()}-evidence`);
      const memo = await tool("export_brief", { mapId, kind: "decision-memo", locale: "zh" });
      assert.equal(memo.evidence.reviewed, 1);
      await button(page, "下载交付包").click();
      const download = page.waitForEvent("download");
      await confirm("下载 ZIP");
      const data = readFileSync(await (await download).path());
      const backup = checkBundle(data, memo);
      assert.equal(backup, readFileSync(join(runtime.dir, `${mapId}.loomind.json`), "utf8"));
      const change = await tool("propose_changes", { mapId, baseVersion: memo.version, ops: [{ kind: "setTitle", targetTopicId, title: "调整为全年采购" }] });
      await button(page, "刷新").click();
      await expect(page.locator("#panel")).toContainText("1 个需复核");
      await button(page, "采纳 1 项").click();
      await confirm("确认采纳");
      await expect(page.locator("#revision")).toHaveText("v4");
      assert.equal((await tool("review_status", { reviewId: change.reviewId })).status, "applied");
      await button(page, "查看依据：调整为全年采购").click();
      await expect(page.locator("#panel")).toContainText("请重新对照原文");
      await button(page, "恢复上版").click();
      await confirm("确认恢复");
      await expect(page.locator("#revision")).toHaveText("v5");
      const restored = await tool("read_map", { mapId, focusTopicId: targetTopicId });
      assert.equal(restored.focus.status, "reviewed");
      assert.equal(readFileSync(join(runtime.dir, `${mapId}.loomind.json`), "utf8"), backup);
      const unwanted = await tool("propose_changes", { mapId, baseVersion: restored.version, ops: [{ kind: "setNote", targetTopicId, markdown: "不采纳" }] });
      await button(page, "刷新").click();
      await button(page, "全部拒绝").click();
      await confirm("确认拒绝");
      await expect(page.locator("#notice")).toContainText("已拒绝全部");
      assert.equal((await tool("review_status", { reviewId: unwanted.reviewId })).status, "rejected");
      assert.equal((await tool("read_map", { mapId })).version, restored.version);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.reload();
      await graphReady(page);
      await button(page, "大纲").click();
      await button(page, "展开或折叠：核心目标").click();
      await expect(page.locator("#outline")).not.toContainText("降低供应风险");
      await page.getByRole("searchbox").fill("询价单");
      await page.locator("#outline .entry").click();
      await expect(page.locator("#panel")).toContainText("80 万元");
      await save(page, `${engine.name()}-mobile`);
      assert.equal(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth), true);
      assert.deepEqual(errors, []);
    } catch (error) {
      await save(page, `${engine.name()}-failure`);
      throw error;
    } finally { await browser.close(); }
  });
}
