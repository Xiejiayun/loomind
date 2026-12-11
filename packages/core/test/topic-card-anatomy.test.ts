import { describe, expect, it } from "vitest";
import {
  computeSheetLayout,
  createDocument,
  createRichText,
  createSheet,
  createTopic,
  formatProvenanceBadge,
  getSkeleton,
  HeadlessTextMeasurer,
  measureTopicBox,
  PROVENANCE_BADGE_MAX_WIDTH,
  serializeToSvg,
} from "../src/index.js";

describe("topic card box anatomy, callout alignment, and SVG parity", () => {
  it("formats provenance badges consistently across locator, page, paragraph, line range, count, and origin", () => {
    expect(
      formatProvenanceBadge({
        origin: "source",
        citations: [
          {
            id: "c1",
            sourceName: "《从0到1》",
            sourceKind: "text",
            locator: "  第3-5章：竞争、垄断与持久优势  ",
          },
          { id: "c2", sourceName: "笔记", sourceKind: "text", page: 42 },
        ],
      }),
    ).toEqual({
      label: "第3-5章：竞争、垄断与持久优势",
      extraCount: 1,
      fullText: "第3-5章：竞争、垄断与持久优势 +1",
    });

    expect(
      formatProvenanceBadge({
        origin: "source",
        citations: [{ id: "c1", sourceName: "Doc", sourceKind: "text", firstLine: 12, lastLine: 28 }],
      }),
    ).toEqual({
      label: "L12-28",
      extraCount: 0,
      fullText: "L12-28",
    });

    expect(
      formatProvenanceBadge({
        origin: "source",
        citations: [{ id: "c1", sourceName: "Doc", sourceKind: "text", firstLine: 9 }],
      }),
    ).toEqual({
      label: "L9",
      extraCount: 0,
      fullText: "L9",
    });

    expect(formatProvenanceBadge({ origin: "ai", citations: [] })).toEqual({
      label: "AI",
      extraCount: 0,
      fullText: "AI",
    });
  });

  it("reserves bounded badge width plus flex gap so long CJK provenance locators never collide with the title", () => {
    const measurer = new HeadlessTextMeasurer();
    const token = getSkeleton("xmind-organic").depth1;

    const plain = createTopic("plain", "护城河：创造价值，也留住价值");
    const withLongLocator = createTopic("cited", "护城河：创造价值，也留住价值", {
      provenance: {
        origin: "source",
        citations: [
          {
            id: "cit-1",
            sourceName: "《从0到1》",
            sourceKind: "text",
            locator: "第3-5章：竞争、垄断与持久优势",
          },
        ],
      },
    });
    const withHugeLocator = createTopic("huge", "护城河：创造价值，也留住价值", {
      provenance: {
        origin: "source",
        citations: [
          {
            id: "cit-2",
            sourceName: "长文献",
            sourceKind: "pdf",
            locator: "第1-10章：非常非常长的定位器文本用来验证徽标宽度上限不会被无限撑开",
          },
          { id: "cit-3", sourceName: "附注", sourceKind: "text", page: 12 },
        ],
      },
    });

    const mPlain = measureTopicBox(plain, token, measurer, false);
    const mLong = measureTopicBox(withLongLocator, token, measurer, false);
    const mHuge = measureTopicBox(withHugeLocator, token, measurer, false);

    // Long locator reserves full capped badge width + 6px flex gap
    expect(mLong.contentWidth - mPlain.contentWidth).toBe(PROVENANCE_BADGE_MAX_WIDTH + 6);
    // Even longer locator stays capped at PROVENANCE_BADGE_MAX_WIDTH + 6px
    expect(mHuge.contentWidth).toBe(mLong.contentWidth);
  });

  it("re-measures wrapped title height when customWidth shares the row with icons and badges", () => {
    const measurer = new HeadlessTextMeasurer();
    const token = getSkeleton("classic-cards").depth1;

    const plainCustom = createTopic("custom-plain", "产品架构与长期护城河规划", {
      customWidth: 220,
    });
    const crowdedCustom = createTopic("custom-crowded", "产品架构与长期护城河规划", {
      customWidth: 220,
      markers: ["priority:1", "flag:red"],
      note: { format: "markdown", text: "备注" },
      provenance: {
        origin: "source",
        citations: [{ id: "c1", sourceName: "Src", sourceKind: "text", locator: "第3-5章：竞争与垄断" }],
      },
    });

    const mPlain = measureTopicBox(plainCustom, token, measurer, false);
    const mCrowded = measureTopicBox(crowdedCustom, token, measurer, false);
    expect(mCrowded.contentHeight).toBeGreaterThan(mPlain.contentHeight);
  });

  it("symmetrically centers contentBox and calloutBox when a callout is wider than its card and aligns org/timeline edges", () => {
    const narrowWithWideCallout = createTopic("b1", "短卡", {
      callout: {
        id: "co-1",
        title: createRichText("这条批注明显比下方主题卡片宽得多，用来验证卡片居中与连线对齐。"),
      },
      children: [createTopic("b1-c1", "子项")],
    });
    const root = createTopic("root", "主题", { children: [narrowWithWideCallout] });

    for (const structure of ["mindmap", "org", "timeline", "indented"] as const) {
      const doc = createDocument([createSheet("s1", structure, root, { structure })]);
      const layout = computeSheetLayout(doc);
      const node = layout.nodes.get("b1")!;
      expect(node.calloutBox).toBeDefined();
      expect(node.calloutBox!.width).toBeGreaterThan(node.contentBox.width);

      const contentCenterX = node.contentBox.x + node.contentBox.width / 2;
      const calloutCenterX = node.calloutBox!.x + node.calloutBox!.width / 2;
      expect(Math.abs(contentCenterX - calloutCenterX)).toBeLessThanOrEqual(1);
      expect(node.calloutBox!.y + node.calloutBox!.height).toBeLessThan(node.contentBox.y);

      if (structure === "org") {
        // Incoming top-down org edge stops at the top of the callout instead of piercing through it
        const edge = layout.edges.find((e) => e.id === "e:root->b1")!;
        expect(edge.svgPath).toContain(String(Math.round(node.calloutBox!.y * 10) / 10));
      }
      if (structure === "indented") {
        // Indented child stays strictly to the right of the parent's vertical trunk
        const child = layout.nodes.get("b1-c1")!;
        const trunkX = node.contentBox.x + 14;
        expect(child.contentBox.x).toBeGreaterThan(trunkX);
      }
    }
  });

  it("keeps dark-palette treeTable cell text readable instead of dark-on-dark", () => {
    const root = createTopic("root", "核心对比", {
      children: [
        createTopic("r1", "护城河：创造价值", {
          properties: [{ key: "评分", value: "9.4/10", kind: "score" }],
          children: [createTopic("r1-c1", "细分赛道")],
        }),
      ],
    });
    const doc = createDocument(
      [createSheet("s1", "Table", root, { structure: "treeTable" })],
      { paletteId: "midnight-neon", skeletonId: "xmind-organic" },
    );
    const layout = computeSheetLayout(doc);
    const r1 = layout.nodes.get("r1")!;
    expect(r1.fillColor).toBe("#00000000");
    expect(r1.isDarkBg).toBe(true);
    expect(r1.textColor).toBe("#F8FAFCFF");
  });

  it("wraps long callout text into multiple tspan lines in SVG export", () => {
    const root = createTopic("root", "Root", {
      children: [
        createTopic("c1", "护城河", {
          callout: {
            id: "co-1",
            title: createRichText("蒂尔推崇的是靠独特价值形成的领先地位，不是把“成为垄断者”当成行动指令。"),
          },
        }),
      ],
    });
    const doc = createDocument([createSheet("s1", "SVG", root)]);
    const layout = computeSheetLayout(doc);
    const svg = serializeToSvg(doc, layout);
    expect(svg).toContain("<tspan");
    expect(svg).toContain("蒂尔推崇");
  });
});
