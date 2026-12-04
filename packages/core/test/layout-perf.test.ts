import { describe, expect, it } from "vitest";
import { flextree } from "d3-flextree";
import {
  applyMindmapCommand,
  canonicalJson,
  createDocument,
  createRichText,
  createSheet,
  createTopic,
  LayoutEngine,
  LocalImmerSyncAdapter,
  MindmapDocumentSchema,
  safeParseMindmapDocument,
  type MindmapCommand,
  type RichTextDoc,
  type TextMeasureOptions,
} from "../src/index.js";
import { LoroSyncAdapter } from "../src/store/loro-adapter.js";
import { FastFlexNode, runFastFlextree } from "../src/layout/structures/flextree-fast.js";

function createLargeDocument(branchCount: number, childrenPerBranch: number, leavesPerChild: number) {
  let counter = 0;
  const branches = Array.from({ length: branchCount }, (_, bi) =>
    createTopic(`b-${bi}`, `Branch ${bi + 1}`, {
      children: Array.from({ length: childrenPerBranch }, (_, ci) =>
        createTopic(`c-${bi}-${ci}`, `Subtopic ${bi + 1}.${ci + 1}`, {
          children: Array.from({ length: leavesPerChild }, (_, li) => {
            counter += 1;
            return createTopic(`l-${bi}-${ci}-${li}`, `Leaf item #${counter}`);
          }),
        }),
      ),
    }),
  );
  const root = createTopic("root", "Large Map Root", { children: branches });
  return createDocument([createSheet("s1", "Large Sheet", root)]);
}

describe("LayoutEngine large-map performance & cache hygiene", () => {
  it("computes a 1,000+ node mindmap cleanly and benefits from incremental measure cache", () => {
    // 1 + 10 + 100 + 900 = 1011 topics
    const doc = createLargeDocument(10, 10, 9);
    const engine = new LayoutEngine();

    const first = engine.compute(doc, "s1");
    expect(first.nodes.size).toBe(1011);
    expect(first.edges.length).toBe(1010);

    // Mutate a single leaf title and verify incremental recompute stays fast and accurate
    const updated = structuredClone(doc);
    updated.sheets[0].rootTopic.children[0].children[0].children[0].title = createRichText("Updated Leaf Node Title");
    const t0 = performance.now();
    const second = engine.compute(updated, "s1");
    const elapsedMs = performance.now() - t0;

    expect(second.nodes.size).toBe(1011);
    expect(elapsedMs).toBeLessThan(2000);
    // Spatial index returns localized viewport hits accurately
    const rootBox = second.nodes.get("root")!.contentBox;
    const viewportHits = second.spatialIndex.search({
      minX: rootBox.x - 10,
      minY: rootBox.y - 10,
      maxX: rootBox.x + rootBox.width + 10,
      maxY: rootBox.y + rootBox.height + 10,
    });
    expect(viewportHits.some((h) => h.topicId === "root")).toBe(true);
  });

  it("evicts stale measurement cache entries after shrinking a large map", () => {
    const bigDoc = createLargeDocument(8, 10, 8); // 729 nodes
    const engine = new LayoutEngine();
    const bigLayout = engine.compute(bigDoc, "s1");
    expect(bigLayout.edgeSpatialIndex).toBeDefined();

    const smallDoc = createDocument([createSheet("s2", "Small", createTopic("s-root", "Small"))]);
    const res = engine.compute(smallDoc, "s2");
    expect(res.nodes.size).toBe(1);
    expect(res.edgeSpatialIndex).toBeUndefined();
    // Internal cache should have been pruned down to just the active sheet's measured node
    const cacheSize = (engine as unknown as { measureCache: Map<string, unknown> }).measureCache.size;
    expect(cacheSize).toBe(1);
  });

  it("reuses WeakMap topic measurements on structurally shared subtrees without re-measuring", () => {
    const doc = createLargeDocument(6, 5, 4);
    let measureCalls = 0;
    const countingMeasurer = {
      measureRichText(rt: RichTextDoc, opts: TextMeasureOptions) {
        measureCalls += 1;
        return { width: Math.min(opts.maxWidth, 80), height: 22, lines: [rt.content.length ? "x" : ""] };
      },
      measurePlainText(text: string, opts: TextMeasureOptions) {
        measureCalls += 1;
        return { width: Math.min(opts.maxWidth, Math.max(24, text.length * 8)), height: 22, lines: [text] };
      },
    };
    const engine = new LayoutEngine(countingMeasurer);
    engine.compute(doc, "s1");
    const firstCalls = measureCalls;
    expect(firstCalls).toBeGreaterThan(100);

    // Replace only one leaf object while structurally sharing every other topic reference
    const firstBranch = doc.sheets[0].rootTopic.children[0];
    const firstChild = firstBranch.children[0];
    const patchedLeaf = { ...firstChild.children[0], title: createRichText("Edited Leaf") };
    const patchedDoc = {
      ...doc,
      sheets: [{
        ...doc.sheets[0],
        rootTopic: {
          ...doc.sheets[0].rootTopic,
          children: [
            {
              ...firstBranch,
              children: [
                { ...firstChild, children: [patchedLeaf, ...firstChild.children.slice(1)] },
                ...firstBranch.children.slice(1),
              ],
            },
            ...doc.sheets[0].rootTopic.children.slice(1),
          ],
        },
      }],
    };

    measureCalls = 0;
    engine.compute(patchedDoc, "s1");
    expect(measureCalls).toBe(1);

    // In-place mutation of a topic title must also invalidate that topic's measurement cache
    patchedLeaf.title = createRichText("In-place Mutated Leaf Title");
    measureCalls = 0;
    engine.compute(patchedDoc, "s1");
    expect(measureCalls).toBe(1);
  });

  it("matches MindmapDocumentSchema.safeParse output and rejection parity in safeParseMindmapDocument", () => {
    const complex = createDocument([
      createSheet(
        "s1",
        "Complex",
        createTopic("root", "Root", {
          note: { format: "markdown", text: "Hello" },
          href: { kind: "url", target: "https://example.com", label: "Site" },
          labels: ["a", "b"],
          task: { status: "todo" },
          callout: { id: "co-1", title: createRichText("Note") },
          equation: { latex: "E=mc^2" },
          provenance: {
            origin: "source",
            citations: [{ id: "c1", sourceName: "Doc", sourceKind: "pdf", page: 2, url: "https://example.com/p2" }],
          },
          children: [
            createTopic("c1", "Child", {
              style: { fillColor: "#3B82F6FF", fontSize: 16, fontWeight: 600, fontFamily: "Inter, sans-serif" },
              href: { kind: "mapTopic", mapId: "m1", target: "t1", label: "Cross" },
            }),
          ],
        }),
        {
          boundaries: [{ id: "b1", target: { kind: "subtree", topicId: "c1" }, shape: "rounded" }],
          relationships: [{ id: "r1", fromId: "root", toId: "c1", control1Offset: { dx: 10, dy: -5 } }],
          pitchPlan: { slides: [{ id: "sl1", topicId: "c1", hidden: false }] },
        },
      ),
    ]);
    complex.assets["safe-svg"] = {
      resourceId: "safe-svg",
      mimeType: "image/svg+xml",
      width: 24,
      height: 24,
      sha256: "abc",
      dataBase64: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>').toString("base64"),
    };

    const withUnknownKeys = {
      ...complex,
      checkpoint: { room: "extra", cursor: 0, snapshot: "AA==" },
      sheets: [{
        ...complex.sheets[0],
        extraSheetKey: true,
        rootTopic: { ...complex.sheets[0].rootTopic, extraTopicKey: 123 },
      }],
    };
    const zodParsed = MindmapDocumentSchema.safeParse(withUnknownKeys);
    const fastParsed = safeParseMindmapDocument(withUnknownKeys);
    expect(zodParsed.success).toBe(true);
    expect(fastParsed.success).toBe(true);
    if (zodParsed.success && fastParsed.success) {
      expect(canonicalJson(fastParsed.data)).toBe(canonicalJson(zodParsed.data));
      expect("checkpoint" in fastParsed.data).toBe(false);
    }

    const invalidCases: unknown[] = [
      null,
      { ...complex, version: 2 },
      { ...complex, activeSheetId: "bad id!" },
      { ...complex, sheets: [] },
      { ...complex, theme: { ...complex.theme, canvasColor: "#123" } },
      {
        ...complex,
        sheets: [{
          ...complex.sheets[0],
          rootTopic: { ...complex.sheets[0].rootTopic, href: { kind: "url", target: "javascript:alert(1)" } },
        }],
      },
      {
        ...complex,
        sheets: [{
          ...complex.sheets[0],
          rootTopic: { ...complex.sheets[0].rootTopic, manualOffset: { dx: Number.NaN, dy: 0 } },
        }],
      },
      {
        ...complex,
        assets: {
          bad: {
            resourceId: "bad",
            mimeType: "image/svg+xml",
            width: 10,
            height: 10,
            sha256: "x",
            dataBase64: Buffer.from('<svg><script>alert(1)</script></svg>').toString("base64"),
          },
        },
      },
    ];
    for (const bad of invalidCases) {
      expect(MindmapDocumentSchema.safeParse(bad).success).toBe(false);
      expect(safeParseMindmapDocument(bad).success).toBe(false);
    }
  });

  it("matches d3-flextree coordinates bit-for-bit in runFastFlextree", () => {
    interface NodeDef { id: string; size: [number, number]; children?: NodeDef[] }
    const spec: NodeDef = {
      id: "root",
      size: [54, 140],
      children: [
        {
          id: "a",
          size: [40, 110],
          children: [
            { id: "a1", size: [30, 80] },
            { id: "a2", size: [65, 130], children: [{ id: "a21", size: [28, 90] }] },
          ],
        },
        { id: "b", size: [92, 160] },
        {
          id: "c",
          size: [36, 95],
          children: [
            { id: "c1", size: [42, 100] },
            { id: "c2", size: [34, 85] },
            { id: "c3", size: [50, 120] },
          ],
        },
      ],
    };

    const spacing = (a: NodeDef, b: NodeDef) => (a.id[0] === b.id[0] ? 0 : 12);
    for (const useSpacing of [false, true]) {
      const ft = flextree<NodeDef>({
        nodeSize: (n) => n.data.size,
        spacing: useSpacing ? (a, b) => spacing(a.data, b.data) : () => 0,
      });
      const d3Root = ft.hierarchy(spec);
      ft(d3Root);
      const expected = new Map<string, { x: number; y: number }>();
      d3Root.each((n) => expected.set(n.data.id, { x: n.x, y: n.y }));

      const buildFast = (def: NodeDef, parent: FastFlexNode<NodeDef, null> | null): FastFlexNode<NodeDef, null> => {
        const node = new FastFlexNode<NodeDef, null>(def, def.size[0], def.size[1], null);
        node.parent = parent;
        if (def.children) node.children = def.children.map((c) => buildFast(c, node));
        return node;
      };
      const fastRoot = buildFast(spec, null);
      runFastFlextree(fastRoot, useSpacing ? spacing : undefined);
      const check = (n: FastFlexNode<NodeDef, null>) => {
        const exp = expected.get(n.data.id)!;
        expect(n.x).toBeCloseTo(exp.x, 10);
        expect(n.y).toBeCloseTo(exp.y, 10);
        n.children?.forEach(check);
      };
      check(fastRoot);
    }
  });

  it("keeps fast-path reducer patches, undo/redo, and Loro peer sync identical across single-topic edits", () => {
    const doc = createLargeDocument(4, 3, 2);
    const local = new LocalImmerSyncAdapter(doc);
    const loro = new LoroSyncAdapter(doc, 1n);
    const peer = LoroSyncAdapter.fromSnapshot(loro.exportSnapshot(), 2n);

    const commands: MindmapCommand[] = [
      { type: "topic/setTitle", sheetId: "s1", topicId: "l-3-2-1", title: createRichText("Renamed") },
      { type: "topic/setNote", sheetId: "s1", topicId: "l-3-2-1", text: "Detailed note" },
      { type: "topic/toggleCollapse", sheetId: "s1", topicId: "c-3-2" },
      { type: "topic/toggleTask", sheetId: "s1", topicId: "l-3-2-1" },
      { type: "topic/setStyle", sheetId: "s1", topicIds: ["l-3-2-1"], shape: "pill", style: { fillColor: "#3B82F6FF" } },
      { type: "topic/moveBy", sheetId: "s1", topicId: "b-3", dx: 25, dy: -15 },
      { type: "topic/setLabels", sheetId: "s1", topicId: "l-3-2-1", labels: ["urgent"] },
      { type: "topic/addChild", sheetId: "s1", parentId: "l-3-2-1", newId: "added-leaf", title: createRichText("New") },
      { type: "topic/setNote", sheetId: "s1", topicId: "l-3-2-1", text: "" },
    ];

    for (const cmd of commands) {
      local.applyCommand(cmd);
      loro.applyCommand(cmd);
      expect(loro.getDocument()).toEqual(local.getDocument());
      expect(peer.importUpdates(loro.exportUpdates(peer.getVersion()))).toBe(true);
      expect(peer.getDocument()).toEqual(local.getDocument());
    }

    for (let i = 0; i < commands.length; i++) {
      local.undo();
      loro.undo();
      expect(loro.getDocument()).toEqual(local.getDocument());
    }
    expect(local.getDocument()).toEqual(doc);

    // Mutate a sheet in place externally and verify cached path lookup self-heals cleanly
    const mutated = structuredClone(doc);
    mutated.sheets[0].rootTopic.children[0].children[0].id = "mutated-id";
    const res = applyMindmapCommand(mutated, { type: "topic/setNote", sheetId: "s1", topicId: "mutated-id", text: "ok" });
    expect(res.nextDoc.sheets[0].rootTopic.children[0].children[0].note?.text).toBe("ok");
  });
});
