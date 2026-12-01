import { describe, expect, it } from "vitest";
import {
  computeSheetLayout,
  createDocument,
  createRichText,
  createSheet,
  createTopic,
  SKELETON_LIST,
  type LayoutBox,
  type MindmapLayoutResult,
  type MindmapTopic,
} from "../src/index.js";

const spacingOptions = ["compact", "balanced", "spacious"] as const;

function variedTopics(prefix: string): MindmapTopic[] {
  return [
    createTopic(`${prefix}-first`, "从问题或资料\n整理成可继续编辑的导图", {
      subtitle: "先说明从提问到可用初稿的过程。\n再验证后续改图和交付是否顺畅。\n不能只看首次生成的结果。",
    }),
    createTopic(`${prefix}-short`, "局限"),
    createTopic(`${prefix}-tall`, "待验证的短板\n初稿之后是否仍然省时\n是否支持多人协作", {
      subtitle: "重点排查长资料漏项。\n检查分支是否重复。\n核对局部修改是否破坏原图。\n验证编辑和导出的额外操作。\n最后再形成完整的比较结论。",
    }),
    createTopic(`${prefix}-last`, "补充证据", { subtitle: "用同一份材料做端到端对照。" }),
  ];
}

function intersects(a: LayoutBox, b: LayoutBox): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x &&
    a.y < b.y + b.height && a.y + a.height > b.y;
}

function expectClearance(layout: MindmapLayoutResult, root: MindmapTopic) {
  const head = layout.nodes.get(root.id)!.contentBox;
  const spineY = head.y + head.height / 2;
  const collisions: string[] = [];
  root.children.forEach((rib, index) => {
    const visit = (topic: MindmapTopic) => {
      const box = layout.nodes.get(topic.id)!.box;
      const clearance = index % 2 === 0 ? spineY - box.y - box.height : box.y - spineY;
      if (clearance <= 2) collisions.push(`${topic.id} crosses the spine`);
      if (!topic.collapsed) topic.children.forEach(visit);
    };
    visit(rib);
  });
  const nodes = [...layout.nodes.values()];
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      if (intersects(nodes[i].box, nodes[j].box)) {
        collisions.push(`${nodes[i].id} overlaps ${nodes[j].id}`);
      }
    }
  }
  expect(collisions).toEqual([]);
  for (const rib of root.children) {
    const diagonal = layout.edges.find((candidate) => candidate.id === `e:${root.id}->${rib.id}`)!
      .svgPath.match(/^M ([\d.-]+) ([\d.-]+) L ([\d.-]+) ([\d.-]+)/)!;
    const [startX, startY, endX, endY] = diagonal.slice(1).map(Number);
    const ribXAt = (y: number) => startX + (endX - startX) * (y - startY) / (endY - startY);
    for (const topic of rib.children) {
      const node = layout.nodes.get(topic.id)!;
      const nearestRibX = Math.min(ribXAt(node.box.y), ribXAt(node.box.y + node.box.height));
      expect(nearestRibX, `${topic.id} should stay clear of the diagonal rib`).toBeGreaterThan(node.box.x + node.box.width);
      const edge = layout.edges.find((candidate) => candidate.id === `e:${rib.id}->${topic.id}`)!;
      const start = edge.svgPath.match(/^M ([\d.-]+) ([\d.-]+)/)!;
      const anchorY = node.contentBox.y + (node.underlineMode ? node.contentBox.height - 1 : node.contentBox.height / 2);
      expect(Number(start[2]), `${topic.id} sub-bone should meet its visible anchor horizontally`).toBeCloseTo(anchorY, 1);
    }
  }
}

describe("fishbone text clearance", () => {
  it.each(SKELETON_LIST.flatMap(({ id }) => spacingOptions.map((spacing) => ({ skeleton: id, spacing }))))(
    "keeps differently sized titles and subtitles clear in $skeleton / $spacing",
    ({ skeleton, spacing }) => {
      const root = createTopic("root", "Loomind 竞品分析", {
        children: Array.from({ length: 6 }, (_, index) => createTopic(`rib-${index}`, `比较范围 ${index + 1}`, {
          children: variedTopics(`rib-${index}`),
        })),
      });
      const doc = createDocument([createSheet("sheet", "比较", root, { structure: "fishbone", spacing })], {
        skeletonId: skeleton,
      });
      const layout = computeSheetLayout(doc);
      expect(layout.nodes.size).toBe(31);
      expectClearance(layout, root);
    },
  );

  it.each(["editorial-underline", "classic-cards"] as const)("reserves space for callouts and visible descendants in %s", (skeletonId) => {
    const makeRib = (id: string) => createTopic(id, "比较范围", {
      children: [
        createTopic(`${id}-callout`, "带批注的长标题\n需要保留顶部空间", {
          subtitle: "补充比较背景。\n说明证据的适用范围。",
          callout: { id: `${id}-note`, title: createRichText("注意\n这里只覆盖已验证的能力") },
        }),
        createTopic(`${id}-deep`, "分层证据", {
          children: [
            createTopic(`${id}-nested`, "继续拆解", {
              children: [createTopic(`${id}-leaf-a`, "用户输入"), createTopic(`${id}-leaf-b`, "最终交付")],
            }),
            createTopic(`${id}-peer`, "独立对照"),
          ],
        }),
        createTopic(`${id}-collapsed`, "暂时折叠", {
          collapsed: true,
          children: [createTopic(`${id}-hidden`, "隐藏的细节\n不应参与占位")],
        }),
      ],
    });
    const root = createTopic("root", "能力分析", { children: [makeRib("above"), makeRib("below")] });
    const doc = createDocument([createSheet("sheet", "分析", root, { structure: "fishbone" })], {
      skeletonId,
    });
    const layout = computeSheetLayout(doc);
    expect(layout.nodes.has("above-hidden")).toBe(false);
    expect(layout.nodes.has("below-hidden")).toBe(false);
    expect(layout.nodes.get("below-callout")!.calloutBox).toBeDefined();
    expectClearance(layout, root);
  });
});
