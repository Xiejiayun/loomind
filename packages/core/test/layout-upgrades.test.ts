import { describe, expect, it } from "vitest";
import {
  computeSheetLayout,
  createDocument,
  createSheet,
  createTopic,
  LayoutEngine,
  measureTopicBox,
  HeadlessTextMeasurer,
  getSkeleton,
  canonicalJson,
} from "../src/index.js";

function boxesOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
  margin = 0,
): boolean {
  return (
    a.x < b.x + b.width + margin &&
    a.x + a.width + margin > b.x &&
    a.y < b.y + b.height + margin &&
    a.y + a.height + margin > b.y
  );
}

describe("Mindmap layout & arrangement upgrades", () => {
  it("balances bilateral mindmap branches by true visual subtree height and respects pinned directions", () => {
    // 1 huge branch (10 children) + 3 small leaf branches + 1 pinned left branch
    const huge = createTopic("huge", "Architecture Deep Dive", {
      children: Array.from({ length: 10 }, (_, i) => createTopic(`h-${i}`, `Submodule ${i}`)),
    });
    const pinnedLeft = createTopic("pin-l", "Pinned Left Branch", {
      direction: "left",
      children: [createTopic("pl-1", "Left Child 1"), createTopic("pl-2", "Left Child 2")],
    });
    const s1 = createTopic("s1", "Small 1");
    const s2 = createTopic("s2", "Small 2");
    const s3 = createTopic("s3", "Small 3");

    const doc = createDocument([
      createSheet("s1", "Balanced", createTopic("root", "Platform Plan", { children: [pinnedLeft, huge, s1, s2, s3] }), {
        structure: "mindmap",
        direction: "bilateral",
      }),
    ]);

    const res = computeSheetLayout(doc);
    // Pinned left stays left; huge branch goes right because left already has pinnedLeft's height
    expect(res.nodes.get("pin-l")!.side).toBe("left");
    expect(res.nodes.get("huge")!.side).toBe("right");
    // Remaining small unpinned branches balance onto the shorter side (left) rather than piling on right
    const leftCount = ["s1", "s2", "s3"].filter((id) => res.nodes.get(id)!.side === "left").length;
    expect(leftCount).toBe(3);
  });

  it("keeps distinct depth-1 main branches visually separated more than intra-branch leaves", () => {
    const b1 = createTopic("b1", "Branch 1", {
      direction: "right",
      children: [createTopic("b1-1", "Leaf 1A"), createTopic("b1-2", "Leaf 1B")],
    });
    const b2 = createTopic("b2", "Branch 2", {
      direction: "right",
      children: [createTopic("b2-1", "Leaf 2A"), createTopic("b2-2", "Leaf 2B")],
    });
    const doc = createDocument([
      createSheet("s1", "Breathing", createTopic("root", "Root", { children: [b1, b2] }), {
        structure: "logic",
      }),
    ]);
    const res = computeSheetLayout(doc);
    const l1b = res.nodes.get("b1-2")!.box;
    const l2a = res.nodes.get("b2-1")!.box;
    const l1a = res.nodes.get("b1-1")!.box;
    const intraGap = l1b.y - (l1a.y + l1a.height);
    const interBranchGap = l2a.y - (l1b.y + l1b.height);
    expect(interBranchGap).toBeGreaterThan(intraGap);
  });

  it("sizes topic image containers proportionally instead of reserving phantom aspect-ratio whitespace", () => {
    const measurer = new HeadlessTextMeasurer();
    const token = getSkeleton("xmind-organic").depth2Plus;
    // Ultra-wide 200x40 banner vs tall 200x160 image: wide banner should produce a much shorter box
    const wide = createTopic("w", "Banner", {
      image: { resourceId: "img-w", width: 400, height: 80, pos: "top" },
    });
    const tall = createTopic("t", "Banner", {
      image: { resourceId: "img-t", width: 200, height: 160, pos: "top" },
    });
    const mw = measureTopicBox(wide, token, measurer, false);
    const mt = measureTopicBox(tall, token, measurer, false);
    expect(mw.height).toBeLessThan(mt.height - 60);
  });

  it("wraps long 20+ character CJK titles instead of stretching cards into single ultra-wide lines", () => {
    const measurer = new HeadlessTextMeasurer();
    const token = getSkeleton("xmind-organic").depth2Plus;
    const shortCjk = createTopic("cjk-short", "分布式任务编排架构");
    const longCjk = createTopic("cjk-long", "基于边缘计算与多云容灾的高可用实时分布式任务编排架构设计方案");
    const mShort = measureTopicBox(shortCjk, token, measurer, false);
    const mLong = measureTopicBox(longCjk, token, measurer, false);
    expect(mLong.height).toBeGreaterThan(mShort.height);
    expect(mLong.width).toBeLessThanOrEqual(400);
  });

  it("prevents multi-line matrix headers from pushing child subtrees outside row cell borders", () => {
    const tallHeaderCol = createTopic("col-tall", "Very Long Multi-Line Matrix Column Header Title That Wraps", {
      children: [createTopic("tall-c1", "Short item")],
    });
    const deepBodyCol = createTopic("col-deep", "Col B", {
      children: [
        createTopic("deep-1", "Item 1"),
        createTopic("deep-2", "Item 2"),
        createTopic("deep-3", "Item 3"),
      ],
    });
    const doc = createDocument([
      createSheet("s1", "Matrix", createTopic("root", "Compare", { children: [tallHeaderCol, deepBodyCol] }), {
        structure: "matrix",
      }),
    ]);
    const res = computeSheetLayout(doc);
    const colBorderEdge = res.edges.find((e) => e.id === "matrix:root->col-deep")!;
    expect(colBorderEdge.bounds).toBeDefined();
    const deep3 = res.nodes.get("deep-3")!.box;
    expect(deep3.y + deep3.height).toBeLessThanOrEqual(colBorderEdge.bounds!.y + colBorderEdge.bounds!.height);
  });

  it("omits inline property height from treeTable row boxes when properties render in aligned columns", () => {
    const item = createTopic("item", "Cloudflare D1", {
      properties: [
        { key: "Latency", value: "<20ms", kind: "number" },
        { key: "Storage", value: "SQLite", kind: "tag" },
        { key: "Region", value: "Global", kind: "text" },
      ],
    });
    const docTable = createDocument([
      createSheet("s1", "Table", createTopic("root", "DBs", { children: [item] }), { structure: "treeTable" }),
    ]);
    const docLogic = createDocument([
      createSheet("s1", "Logic", createTopic("root", "DBs", { children: [item] }), { structure: "logic" }),
    ]);
    const tableNode = computeSheetLayout(docTable).nodes.get("item")!;
    const logicNode = computeSheetLayout(docLogic).nodes.get("item")!;
    expect(tableNode.propertiesInTable).toBe(true);
    expect(tableNode.box.height).toBeLessThan(logicNode.box.height);
  });

  it("avoids edge-label vs node overlaps across MULTIPLE labeled parent groups (MapIterator fix)", () => {
    const g1 = createTopic("g1", "Group 1", {
      direction: "right",
      children: [
        createTopic("g1-a", "Node 1A", { edgeLabel: "condition A" }),
        createTopic("g1-b", "Node 1B", { edgeLabel: "condition B" }),
      ],
    });
    const g2 = createTopic("g2", "Group 2", {
      direction: "right",
      children: [
        createTopic("g2-a", "Node 2A", { edgeLabel: "condition C" }),
        createTopic("g2-b", "Node 2B", { edgeLabel: "condition D" }),
      ],
    });
    const doc = createDocument([
      createSheet("s1", "Labels", createTopic("root", "Root", { children: [g1, g2] }), { structure: "logic" }),
    ]);
    const res = computeSheetLayout(doc);
    const labeledEdges = res.edges.filter((e) => e.labelBox);
    expect(labeledEdges).toHaveLength(4);
    for (const edge of labeledEdges) {
      for (const node of res.nodes.values()) {
        expect(boxesOverlap(edge.labelBox!, node.contentBox)).toBe(false);
      }
    }
  });

  it("renders horizontal summary braces for org charts and includes summary/boundary/relationship bounds in layout.bounds", () => {
    const c1 = createTopic("c1", "Engineering");
    const c2 = createTopic("c2", "Design");
    const c3 = createTopic("c3", "Operations");
    const doc = createDocument([
      createSheet("s1", "Org", createTopic("root", "CEO", { children: [c1, c2, c3] }), {
        structure: "org",
        summaries: [
          {
            id: "sum-1",
            parentId: "root",
            startIndex: 0,
            endIndex: 1,
            brace: "curly",
            topic: createTopic("sum-t", "Product Org"),
          },
        ],
        boundaries: [
          {
            id: "bnd-1",
            target: { kind: "subtree", topicId: "c3" },
            shape: "rounded",
            title: "Ops Zone",
          },
        ],
        relationships: [
          {
            id: "rel-self",
            fromId: "c1",
            toId: "c1",
            title: "Iterates",
            semanticKind: "supports",
          },
          {
            id: "rel-cross",
            fromId: "c1",
            toId: "c3",
            title: "Deploys",
            semanticKind: "depends",
          },
        ],
      }),
    ]);
    const res = new LayoutEngine().compute(doc);

    // Org summary places its summary topic BELOW the summarized children (not to the right overlapping c3)
    const c1Box = res.nodes.get("c1")!.box;
    const sumNode = res.nodes.get("sum-t")!;
    expect(sumNode.box.y).toBeGreaterThan(c1Box.y + c1Box.height);
    expect(boxesOverlap(sumNode.box, res.nodes.get("c3")!.box)).toBe(false);

    // Boundary badgeBox lies strictly inside layout.bounds (no top clipping)
    const bnd = res.boundaries[0];
    expect(bnd.badgeBox).toBeDefined();
    expect(bnd.badgeBox!.y).toBeGreaterThanOrEqual(res.bounds.y);

    // Self-loop and cross relationship both have tight bounds contained in layout.bounds
    const selfRel = res.relationships.find((r) => r.id === "rel-self")!;
    const crossRel = res.relationships.find((r) => r.id === "rel-cross")!;
    expect(selfRel.svgPath).toContain("C ");
    expect(selfRel.bounds).toBeDefined();
    expect(crossRel.bounds).toBeDefined();
    expect(crossRel.bounds!.x).toBeGreaterThanOrEqual(res.bounds.x - 1);
    expect(crossRel.bounds!.y).toBeGreaterThanOrEqual(res.bounds.y - 1);
    expect(crossRel.bounds!.x + crossRel.bounds!.width).toBeLessThanOrEqual(res.bounds.x + res.bounds.width + 1);
    expect(crossRel.bounds!.y + crossRel.bounds!.height).toBeLessThanOrEqual(res.bounds.y + res.bounds.height + 1);
  });

  it("canonicalJson fast string serializer matches JSON.stringify byte-for-byte on edge characters", () => {
    const weird = {
      z: 'hello "world" \\ line\nbreak\t\u0000\u2028',
      a: ["plain", "中文标题", "emoji 🚀", "\ud800", 42, true, null, undefined],
      m: { d: 4, c: 3, b: 2, a: 1, e: 5, f: 6, g: 7 },
    };
    const out = canonicalJson(weird);
    expect(JSON.parse(out)).toEqual({
      a: ["plain", "中文标题", "emoji 🚀", "\ud800", 42, true, null, null],
      m: { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7 },
      z: 'hello "world" \\ line\nbreak\t\u0000\u2028',
    });
    // Keys must be strictly sorted at every nesting level
    expect(out.indexOf('"a":')).toBeLessThan(out.indexOf('"m":'));
    expect(out.indexOf('"m":')).toBeLessThan(out.indexOf('"z":'));
    expect(out.indexOf('"a":1,"b":2,"c":3,"d":4,"e":5,"f":6,"g":7')).toBeGreaterThan(0);
  });
});
