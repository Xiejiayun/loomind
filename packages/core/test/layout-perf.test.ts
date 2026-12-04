import { describe, expect, it } from "vitest";
import {
  createDocument,
  createRichText,
  createSheet,
  createTopic,
  LayoutEngine,
  type RichTextDoc,
  type TextMeasureOptions,
} from "../src/index.js";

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
});
