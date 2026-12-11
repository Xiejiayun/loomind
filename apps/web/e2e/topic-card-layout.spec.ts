import { expect, test } from "@playwright/test";
import { createDocument, createRichText, createSheet, createTopic } from "@mindmap/core/model";
import { confirmImport, openBlankEditor, openFileDialog } from "./fixtures.js";

test.use({ isMobile: false, hasTouch: false, viewport: { width: 1440, height: 900 } });

test("topic cards keep badges, titles, callouts, quick pill, alerts, and narrow toolbar free of overlap", async ({ page }) => {
  await openBlankEditor(page);

  const branch1 = createTopic("b1", "护城河：创造价值，也留住价值", {
    direction: "left",
    callout: {
      id: "co-b1",
      title: createRichText("蒂尔推崇的是靠独特价值形成的领先地位，不是把“成为垄断者”当成行动指令。"),
    },
    provenance: {
      origin: "source",
      citations: [
        {
          id: "cit-1",
          sourceName: "《从0到1》",
          sourceKind: "text",
          locator: "第3-5章：竞争、垄断与持久优势",
          quote: "所有成功的企业都是不同的，每个企业都靠解决独一无二的问题获得了垄断地位。",
        },
      ],
    },
    children: [
      createTopic("b1-c1", "避免同质化红海竞争", {
        subtitle: "竞争会吞噬利润，真正有价值的企业都在寻找尚未被占领的细分赛道。",
        provenance: {
          origin: "source",
          citations: [{ id: "cit-2", sourceName: "《从0到1》", sourceKind: "text", locator: "第3章：所有成功的企业都是不同的" }],
        },
      }),
      createTopic("b1-c2", "专利技术与网络效应", {
        labels: ["核心壁垒", "规模经济", "品牌护城河"],
        properties: [
          { key: "复利周期", value: "3-5年", kind: "date" },
          { key: "护城河评分", value: "9.4/10", kind: "score" },
        ],
        note: { format: "markdown", text: "至少要比次优方案好10倍以上。" },
        href: { kind: "url", target: "https://example.com/zero-to-one", label: "参考章节" },
        provenance: {
          origin: "source",
          citations: [
            { id: "cit-3", sourceName: "《从0到1》", sourceKind: "text", locator: "第5章：后发优势" },
            { id: "cit-4", sourceName: "补充笔记", sourceKind: "text", locator: "p.88" },
          ],
        },
      }),
    ],
  });

  const branch2 = createTopic("b2", "短卡配宽批注", {
    direction: "left",
    callout: {
      id: "co-b2",
      title: createRichText("这条批注明显比下方主题卡片宽得多，用来验证卡片居中、连线对齐与不遮挡。"),
      style: {
        fillColor: "#DBEAFEFF",
        strokeColor: "#3B82F6FF",
        textColor: "#1E3A8AFF",
      },
    },
    children: [
      createTopic("b2-c1", "子节点 A", { edgeLabel: "核心前提", task: { status: "blocked" } }),
      createTopic("b2-c2", "子节点 B", { edgeLabel: "关键约束条件", task: { status: "done" } }),
    ],
  });

  const branch3 = createTopic("b3", "右支：长标签与多徽标压力测试", {
    direction: "right",
    markers: ["priority:1", "flag:red"],
    task: { status: "in_progress" },
    note: { format: "markdown", text: "带备注、链接和长定位器" },
    href: { kind: "url", target: "https://example.com" },
    provenance: {
      origin: "ai",
      citations: [
        {
          id: "cit-5",
          sourceName: "研究报告",
          sourceKind: "web",
          locator: "2026 Q4 行业深度研报 · 第三部分：核心指标拆解与长期趋势",
        },
      ],
    },
    children: [
      createTopic("b3-c1", "二十四字极限单行测试标题附带长溯源徽标刚刚好！", {
        provenance: {
          origin: "source",
          citations: [{ id: "cit-6", sourceName: "报告", sourceKind: "pdf", locator: "附录B：超长定位器文本校验" }],
        },
      }),
      createTopic("b3-c2", "多行超长标题测试超过二十四个字符之后自动换行并与右侧徽标保持清晰间距不重叠", {
        subtitle: "这是一段非常详细的副标题内容，用于检查在卡片内部是否会与边框或下方标签拥挤或溢出。",
        labels: ["标签一", "长标签文本测试二", "标签三", "标签四", "标签五"],
        provenance: {
          origin: "human",
          citations: [{ id: "cit-7", sourceName: "审校", sourceKind: "text", locator: "已人工复核第2版" }],
        },
      }),
    ],
  });

  const root = createTopic("root", "《从0到1》核心洞察", {
    subtitle: "彼得·蒂尔关于创业、垄断与未来创新的思想地图",
    children: [branch1, branch2, branch3],
  });

  const doc = createDocument(
    [createSheet("s1", "Layout Audit", root, { structure: "mindmap", direction: "bilateral" })],
    { skeletonId: "xmind-organic", paletteId: "xmind-rainbow" },
  );

  const dialog = await openFileDialog(page, "Import");
  await dialog.locator("input[type=file]").setInputFiles({
    name: "layout-audit.loomind.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(doc)),
  });
  await confirmImport(dialog);
  await expect(dialog).toBeHidden();

  // Editor alerts never overlap the header, AI chat panel, or shortcuts help trigger, and can be dismissed
  const alertOverlap = await page.evaluate(() => {
    const alert = document.querySelector<HTMLElement>(".lm-editor-alerts");
    if (!alert) return null;
    const ar = alert.getBoundingClientRect();
    const overlaps = (el: Element | null) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return ar.left < r.right && ar.right > r.left && ar.top < r.bottom && ar.bottom > r.top;
    };
    return {
      overlapsHelp: overlaps(document.querySelector('button[aria-label*="Shortcuts"], button[title*="Shortcuts"]')),
      overlapsHeader: overlaps(document.querySelector(".lm-editor-host header")),
      overlapsChat: overlaps(document.querySelector('aside[aria-label*="AI Chat"]')),
    };
  });
  if (alertOverlap) {
    expect(alertOverlap).toEqual({
      overlapsHelp: false,
      overlapsHeader: false,
      overlapsChat: false,
    });
  }
  const dismissBtn = page.locator(".lm-editor-error-dismiss");
  if (await dismissBtn.count()) {
    await dismissBtn.first().click();
    await expect(page.locator(".lm-editor-error[role='alert']")).toHaveCount(0);
  }

  // Close AI Chat so cards render at full canvas width, then verify geometric invariants across all topics
  await page.getByRole("button", { name: "AI Chat" }).click();
  await expect(page.locator('[data-topic-id="b1"] [data-evidence-badge]')).toBeVisible();

  const cardIssues = await page.evaluate(() => {
    const issues: string[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("[data-topic-id]"))) {
      const id = el.dataset.topicId!;
      const card = el.querySelector<HTMLElement>("[data-topic-card]")!;
      const title = el.querySelector<HTMLElement>("[data-topic-title]");
      const badge = el.querySelector<HTMLElement>("[data-evidence-badge]");
      const callout = el.querySelector<HTMLElement>("[data-topic-callout]");
      const cr = card.getBoundingClientRect();
      const tr = title?.getBoundingClientRect();
      const br = badge?.getBoundingClientRect();
      const cor = callout?.getBoundingClientRect();

      if (tr && br && tr.right > br.left + 1 && tr.top < br.bottom && tr.bottom > br.top) {
        issues.push(`${id}: title overlaps evidence badge by ${Math.round(tr.right - br.left)}px`);
      }
      if (tr && tr.right > cr.right + 1) {
        issues.push(`${id}: title overflows card right edge by ${Math.round(tr.right - cr.right)}px`);
      }
      if (br && br.right > cr.right + 1) {
        issues.push(`${id}: badge overflows card right edge by ${Math.round(br.right - cr.right)}px`);
      }
      if (cor && cor.bottom > cr.top + 1) {
        issues.push(`${id}: callout overlaps card top by ${Math.round(cor.bottom - cr.top)}px`);
      }
      if (cor) {
        const calloutCx = cor.left + cor.width / 2;
        const cardCx = cr.left + cr.width / 2;
        if (Math.abs(calloutCx - cardCx) > 3) {
          issues.push(`${id}: callout center (${Math.round(calloutCx)}) != card center (${Math.round(cardCx)})`);
        }
      }
    }
    return issues;
  });
  expect(cardIssues).toEqual([]);

  // Selecting a topic with a callout positions TopicQuickPill above the callout bubble
  await page.locator('[data-topic-id="b1"] [data-topic-card]').click();
  await expect(page.locator("[data-topic-quick-pill]")).toBeVisible();
  const pillClear = await page.evaluate(() => {
    const pill = document.querySelector<HTMLElement>("[data-topic-quick-pill]")!.getBoundingClientRect();
    const callout = document.querySelector<HTMLElement>('[data-topic-id="b1"] [data-topic-callout]')!.getBoundingClientRect();
    return pill.bottom <= callout.top + 1;
  });
  expect(pillClear).toBe(true);

  // Narrow desktop viewport (1024px) keeps every TopToolbar button non-overlapping
  await page.setViewportSize({ width: 1024, height: 768 });
  const toolbarIssues = await page.evaluate(() => {
    const header = document.querySelector<HTMLElement>(".lm-editor-host header");
    if (!header) return ["missing header"];
    const buttons = Array.from(header.querySelectorAll<HTMLElement>("button")).filter((b) => {
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(b).visibility !== "hidden";
    });
    const issues: string[] = [];
    for (let i = 0; i < buttons.length; i++) {
      for (let j = i + 1; j < buttons.length; j++) {
        const a = buttons[i].getBoundingClientRect();
        const b = buttons[j].getBoundingClientRect();
        if (a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1) {
          issues.push(
            `${buttons[i].textContent?.trim() || buttons[i].getAttribute("aria-label")} overlaps ${buttons[j].textContent?.trim() || buttons[j].getAttribute("aria-label")}`,
          );
        }
      }
    }
    return issues;
  });
  expect(toolbarIssues).toEqual([]);
});
