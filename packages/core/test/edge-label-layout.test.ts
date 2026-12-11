import { describe, expect, it } from "vitest";
import {
  computeSheetLayout,
  createDocument,
  createSheet,
  createTopic,
  HeadlessTextMeasurer,
  LayoutEngine,
  measureEdgeLabel,
  serializeToSvg,
  SKELETON_LIST,
  type LayoutBox,
  type LayoutEdge,
  type MindmapLayoutResult,
  type MindmapSheet,
  type MindmapStructure,
  type MindmapTopic,
  type TextMeasurer,
} from "../src/index.js";

function boxesOverlap(a: LayoutBox, b: LayoutBox, eps = 0.01): boolean {
  return (
    a.x < b.x + b.width - eps &&
    a.x + a.width > b.x + eps &&
    a.y < b.y + b.height - eps &&
    a.y + a.height > b.y + eps
  );
}

function assertZeroEdgeLabelOverlaps(layout: MindmapLayoutResult, context: string): LayoutEdge[] {
  const labeledEdges = layout.edges.filter((e) => Boolean(e.label));
  expect(labeledEdges.length, `${context}: expected at least one labeled edge`).toBeGreaterThan(0);

  const nodes = Array.from(layout.nodes.values());
  for (const edge of labeledEdges) {
    expect(edge.labelPos, `${context} (${edge.id}): missing labelPos`).toBeDefined();
    expect(edge.labelBox, `${context} (${edge.id}): missing labelBox`).toBeDefined();
    expect(edge.labelLines?.length, `${context} (${edge.id}): missing labelLines`).toBeGreaterThan(0);

    const lb = edge.labelBox!;
    expect(lb.x, `${context} (${edge.id}): labelBox left outside totalBounds`).toBeGreaterThanOrEqual(
      layout.bounds.x - 0.1,
    );
    expect(lb.y, `${context} (${edge.id}): labelBox top outside totalBounds`).toBeGreaterThanOrEqual(
      layout.bounds.y - 0.1,
    );
    expect(lb.x + lb.width, `${context} (${edge.id}): labelBox right outside totalBounds`).toBeLessThanOrEqual(
      layout.bounds.x + layout.bounds.width + 0.1,
    );
    expect(lb.y + lb.height, `${context} (${edge.id}): labelBox bottom outside totalBounds`).toBeLessThanOrEqual(
      layout.bounds.y + layout.bounds.height + 0.1,
    );

    for (const node of nodes) {
      expect(
        boxesOverlap(lb, node.box),
        `${context}: labelBox for ${edge.id} (${edge.label}) ${JSON.stringify(lb)} overlaps node ${node.id} ${JSON.stringify(node.box)}`,
      ).toBe(false);
    }
  }

  for (let i = 0; i < labeledEdges.length; i++) {
    for (let j = i + 1; j < labeledEdges.length; j++) {
      const a = labeledEdges[i];
      const b = labeledEdges[j];
      expect(
        boxesOverlap(a.labelBox!, b.labelBox!),
        `${context}: labelBox ${a.id} (${a.label}) ${JSON.stringify(a.labelBox)} overlaps ${b.id} (${b.label}) ${JSON.stringify(b.labelBox)}`,
      ).toBe(false);
    }
  }

  return labeledEdges;
}

describe("Edge label measurement, layout reservation & collision avoidance", () => {
  it("reproduces the user screenshot scenario (xmind-organic + warm-paper) with generous clearance and zero overlap", () => {
    const branch = createTopic("branch-swap", "行程变动时怎么换", {
      direction: "right",
      children: [
        createTopic("c-weather", "长城遇雨雪或大风", { edgeLabel: "天气不佳" }),
        createTopic("c-halfday", "首日下午才到北京", { edgeLabel: "首日不足半天" }),
        createTopic("c-palace", "故宫没约上", { edgeLabel: "预约失败" }),
      ],
    });
    const root = createTopic("root", "北京五日游攻略", {
      children: [
        branch,
        createTopic("other-left", "预算与交通", {
          direction: "left",
          children: [
            createTopic("l1", "地铁优先", { edgeLabel: "早高峰避堵" }),
            createTopic("l2", "机场快轨", { edgeLabel: "落地直达市区" }),
          ],
        }),
      ],
    });
    const doc = createDocument([createSheet("s1", "Beijing", root)], {
      skeletonId: "xmind-organic",
      paletteId: "warm-paper",
    });

    const layout = computeSheetLayout(doc);
    assertZeroEdgeLabelOverlaps(layout, "screenshot-repro");

    const parentNode = layout.nodes.get("branch-swap")!;
    const childEdges = ["c-weather", "c-halfday", "c-palace"].map((id) => {
      const edge = layout.edges.find((e) => e.fromId === "branch-swap" && e.toId === id)!;
      expect(edge).toBeDefined();
      return edge;
    });

    for (const edge of childEdges) {
      const lb = edge.labelBox!;
      const childNode = layout.nodes.get(edge.toId)!;
      const leftGap = lb.x - (parentNode.box.x + parentNode.box.width);
      const rightGap = childNode.box.x - (lb.x + lb.width);
      expect(leftGap, `${edge.toId} left horizontal clearance`).toBeGreaterThanOrEqual(10);
      expect(rightGap, `${edge.toId} right horizontal clearance`).toBeGreaterThanOrEqual(10);
    }

    // Adjacent sibling label pills must have >= 6px vertical gap
    const sorted = [...childEdges].sort((a, b) => a.labelBox!.y - b.labelBox!.y);
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1].labelBox!;
      const cur = sorted[i].labelBox!;
      const gapY = cur.y - (prev.y + prev.height);
      expect(gapY, `vertical pill gap between ${sorted[i - 1].toId} and ${sorted[i].toId}`).toBeGreaterThanOrEqual(6);
    }
  });

  it("prevents underlineMode label overhang from colliding with a wider sibling below in compact spacing", () => {
    for (const skeleton of SKELETON_LIST) {
      for (const direction of ["leftRight", "rightLeft"] as const) {
        const doc = createDocument(
          [
            createSheet(
              "s1",
              "Underline Overhang",
              createTopic("root", "Root", {
                children: [
                  createTopic("b1", "Short", {
                    shape: "underline",
                    children: [
                      createTopic("b1a", "Sub A", { edgeLabel: "首日不足半天" }),
                    ],
                  }),
                  createTopic("b2", "A Much Wider Sibling Below Whose Card Extends Far Across The Corridor"),
                  createTopic("b3", "Short 2", {
                    shape: "underline",
                    children: [
                      createTopic("b3a", "Sub B", { edgeLabel: "预约失败" }),
                      createTopic("b3b", "Sub C", { edgeLabel: "天气不佳" }),
                    ],
                  }),
                ],
              }),
              { structure: "logic", direction, spacing: "compact" },
            ),
          ],
          { skeletonId: skeleton.id },
        );

        const layout = computeSheetLayout(doc);
        assertZeroEdgeLabelOverlaps(layout, `underline-overhang/${skeleton.id}/${direction}`);
      }
    }
  });

  it("sweeps structures, directions, all 5 skeletons x all 3 spacings with zero overlaps", () => {
    const spacings: MindmapSheet["spacing"][] = ["compact", "balanced", "spacious"];

    const buildRichTree = (): MindmapTopic =>
      createTopic("root", "Decision Matrix", {
        children: [
          createTopic("b1", "Primary Path", {
            edgeLabel: "If p99 > 5s",
            children: [
              createTopic("b1a", "Short A", { edgeLabel: "Yes" }),
              createTopic("b1b", "Short B", { edgeLabel: "No" }),
              createTopic("b1c", "工作日高峰时段", { edgeLabel: "工作日高峰时段改道方案" }),
              createTopic("b1d", "Unlabeled Sibling"),
              createTopic("b1e", "Wrapped", {
                edgeLabel: "When upstream circuit breaker stays open beyond 30 seconds fallback immediately",
              }),
            ],
          }),
          createTopic("b2", "Secondary Path", {
            edgeLabel: "首日不足半天",
            children: [
              createTopic("b2a", "Step 1", { edgeLabel: "天气不佳" }),
              createTopic("b2b", "Step 2", { edgeLabel: "预约失败" }),
            ],
          }),
          createTopic("b3", "Tertiary Path", {
            edgeLabel: "Fallback",
            children: [
              createTopic("b3a", "Backup", { edgeLabel: "应急切换方案" }),
            ],
          }),
          createTopic("b4", "Quaternary Path", {
            edgeLabel: "最终兜底策略",
          }),
        ],
      });

    const cases: Array<{
      name: string;
      structure: MindmapStructure;
      direction: MindmapSheet["direction"];
      branchOrder?: MindmapSheet["branchOrder"];
    }> = [
      { name: "mindmap-bilateral", structure: "mindmap", direction: "bilateral" },
      { name: "mindmap-clockwise", structure: "mindmap", direction: "bilateral", branchOrder: "clockwise" },
      { name: "mindmap-lr", structure: "mindmap", direction: "leftRight" },
      { name: "mindmap-rl", structure: "mindmap", direction: "rightLeft" },
      { name: "logic-lr", structure: "logic", direction: "leftRight" },
      { name: "logic-rl", structure: "logic", direction: "rightLeft" },
      { name: "org-td", structure: "org", direction: "topDown" },
      { name: "org-bu", structure: "org", direction: "bottomUp" },
      { name: "indented", structure: "indented", direction: "leftRight" },
      { name: "timeline-lr", structure: "timeline", direction: "leftRight" },
      { name: "timeline-rl", structure: "timeline", direction: "rightLeft" },
      { name: "timeline-td", structure: "timeline", direction: "topDown" },
      { name: "timeline-bu", structure: "timeline", direction: "bottomUp" },
      { name: "fishbone", structure: "fishbone", direction: "leftRight" },
    ];

    for (const c of cases) {
      for (const skeleton of SKELETON_LIST) {
        for (const spacing of spacings) {
          const doc = createDocument(
            [
              createSheet("s1", c.name, buildRichTree(), {
                structure: c.structure,
                direction: c.direction,
                branchOrder: c.branchOrder,
                spacing,
              }),
            ],
            { skeletonId: skeleton.id },
          );
          const layout = computeSheetLayout(doc);
          assertZeroEdgeLabelOverlaps(layout, `${c.name}/${skeleton.id}/${spacing}`);
        }
      }
    }
  });

  it("handles 5+ closely stacked short labeled siblings, mixed labeled/unlabeled siblings, and fold/elbow line overrides", () => {
    for (const lineKind of ["bezier", "elbow", "fold", "tapered"] as const) {
      for (const spacing of ["compact", "balanced"] as const) {
        const doc = createDocument([
          createSheet(
            "s1",
            `Dense-${lineKind}`,
            createTopic("root", "Hub", {
              style: { lineKind },
              children: [
                createTopic("c1", "A", { edgeLabel: "Alpha" }),
                createTopic("c2", "B", { edgeLabel: "Beta" }),
                createTopic("c3", "C"),
                createTopic("c4", "D", { edgeLabel: "Gamma" }),
                createTopic("c5", "E", { edgeLabel: "Delta" }),
                createTopic("c6", "F", { edgeLabel: "Epsilon" }),
                createTopic("c7", "G", { edgeLabel: "这是一条非常长的中文边缘标签测试超宽换行自动避让效果是否准确无重叠" }),
              ],
            }),
            { structure: "logic", direction: "leftRight", spacing },
          ),
        ]);
        const layout = computeSheetLayout(doc);
        assertZeroEdgeLabelOverlaps(layout, `dense/${lineKind}/${spacing}`);
      }
    }
  });

  it("keeps manualOffset drag preview and committed layout identical with valid edge label geometry", () => {
    const branch = createTopic("b1", "Movable Branch", {
      edgeLabel: "条件分支",
      manualOffset: { dx: 12, dy: -8 },
      children: [
        createTopic("c1", "Leaf One", { edgeLabel: "天气不佳" }),
        createTopic("c2", "Leaf Two", { edgeLabel: "首日不足半天" }),
      ],
    });
    const doc = createDocument([
      createSheet("s1", "Drag", createTopic("root", "Root", { children: [branch, createTopic("b2", "Static")] }), {
        structure: "logic",
      }),
    ]);

    const engine = new LayoutEngine();
    const place = engine.prepare(doc);
    const preview = place({ topicId: "b1", dx: 40, dy: 30 });
    branch.manualOffset = { dx: 52, dy: 22 };
    const committed = engine.compute(doc);

    expect(committed.edges).toEqual(preview.edges);
    for (const edge of committed.edges.filter((e) => e.label)) {
      expect(edge.labelBox).toBeDefined();
      expect(edge.labelPos).toBeDefined();
      expect(edge.labelLines?.length).toBeGreaterThan(0);
    }
  });

  it("measures multi-line wrapped edge labels cleanly and matches custom wider measurers", () => {
    const baseMeasurer = new HeadlessTextMeasurer();
    const single = measureEdgeLabel("日本語エッジラベル", baseMeasurer);
    expect(single.lines).toHaveLength(1);
    expect(single.height).toBe(18);

    const longLabel = "This is a deliberately long sixty-character edge label text!!";
    const wideMeasurer: TextMeasurer = {
      measureRichText(doc, opts) {
        return baseMeasurer.measureRichText(doc, opts);
      },
      measurePlainText(text, opts) {
        const res = baseMeasurer.measurePlainText(text, { ...opts, maxWidth: Math.min(opts.maxWidth, 120) });
        return { ...res, width: Math.ceil(res.width * 1.25) };
      },
    };
    const wrapped = measureEdgeLabel(longLabel, wideMeasurer);
    expect(wrapped.lines.length).toBeGreaterThan(1);
    expect(wrapped.height).toBe(wrapped.lines.length * 14 + 6);

    const doc = createDocument([
      createSheet(
        "s1",
        "Wrapped",
        createTopic("root", "Root", {
          children: [
            createTopic("c1", "Child 1", { edgeLabel: longLabel }),
            createTopic("c2", "Child 2", { edgeLabel: longLabel }),
          ],
        }),
        { structure: "logic", spacing: "compact" },
      ),
    ]);
    const layout = computeSheetLayout(doc, "s1", wideMeasurer);
    const labeled = assertZeroEdgeLabelOverlaps(layout, "wrapped-wide-measurer");
    expect(labeled[0].labelLines!.length).toBeGreaterThan(1);
    expect(labeled[0].labelBox!.height).toBe(labeled[0].labelLines!.length * 14 + 6);
  });

  it("includes edge label boxes in edgeSpatialIndex for large maps (>64 edges)", () => {
    const branches = Array.from({ length: 8 }, (_, bi) =>
      createTopic(`b-${bi}`, `Branch ${bi}`, {
        edgeLabel: bi === 0 ? "首日不足半天" : undefined,
        children: Array.from({ length: 8 }, (_, ci) =>
          createTopic(`c-${bi}-${ci}`, `Child ${bi}.${ci}`, {
            edgeLabel: ci === 0 ? "天气不佳" : undefined,
          }),
        ),
      }),
    );
    const doc = createDocument([createSheet("s1", "Large", createTopic("root", "Root", { children: branches }))]);
    const layout = computeSheetLayout(doc);
    expect(layout.edges.length).toBeGreaterThan(64);
    expect(layout.edgeSpatialIndex).toBeDefined();

    const labeledEdge = layout.edges.find((e) => e.toId === "b-0")!;
    const lb = labeledEdge.labelBox!;
    const hits = layout.edgeSpatialIndex!.search({
      minX: lb.x + 1,
      minY: lb.y + 1,
      maxX: lb.x + lb.width - 1,
      maxY: lb.y + lb.height - 1,
    });
    expect(hits.some((h) => h.edge.id === labeledEdge.id)).toBe(true);
  });

  it("serializes edge label pills matching edge.labelBox in a second pass after all edge paths (including multi-line <tspan>)", () => {
    const longLabel = "当主景区因极端天气闭园或限流时自动切换室内博物馆备选路线并保留原定餐饮预约";
    const doc = createDocument([
      createSheet(
        "s1",
        "SVG Export",
        createTopic("root", "行程总览", {
          children: [
            createTopic("c1", "长城遇雨雪或大风", { edgeLabel: "天气不佳" }),
            createTopic("c2", "室内博物馆备选", { edgeLabel: longLabel }),
          ],
        }),
        { structure: "logic" },
      ),
    ]);
    const layout = computeSheetLayout(doc);
    const svg = serializeToSvg(doc, { layout });

    const edge1 = layout.edges.find((e) => e.toId === "c1")!;
    const edge2 = layout.edges.find((e) => e.toId === "c2")!;
    const rect1 = `<rect x="${edge1.labelBox!.x}" y="${edge1.labelBox!.y}" width="${edge1.labelBox!.width}" height="${edge1.labelBox!.height}" rx="5"`;
    const rect2 = `<rect x="${edge2.labelBox!.x}" y="${edge2.labelBox!.y}" width="${edge2.labelBox!.width}" height="${edge2.labelBox!.height}" rx="5"`;
    expect(svg).toContain(rect1);
    expect(svg).toContain(rect2);

    // Multi-line label renders <tspan> elements
    expect(edge2.labelLines!.length).toBeGreaterThan(1);
    expect(svg).toContain("<tspan");

    // All edge <path> elements must appear BEFORE the first edge-label <rect>
    const lastEdgePathIdx = Math.max(
      svg.indexOf(edge1.fillPath ?? edge1.svgPath),
      svg.indexOf(edge2.fillPath ?? edge2.svgPath),
    );
    const firstLabelRectIdx = Math.min(svg.indexOf(rect1), svg.indexOf(rect2));
    expect(lastEdgePathIdx).toBeGreaterThan(-1);
    expect(firstLabelRectIdx).toBeGreaterThan(lastEdgePathIdx);
  });
});
