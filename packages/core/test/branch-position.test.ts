import { describe, expect, it } from "vitest";
import { buildBezierPath, buildElbowPath, createDocument, createSheet, createTopic, LayoutEngine, type MindmapStructure } from "../src/index.js";

const structures: MindmapStructure[] = ["mindmap", "logic", "org", "brace", "indented", "timeline", "fishbone", "matrix", "treeTable"];

describe("positioning a branch without detaching it", () => {
  it("routes both the incoming curve and the child elbow of a mixed-layout branch to its displayed anchors", () => {
    const branch = createTopic("branch", "Branch", { structure: "org", children: [createTopic("leaf", "Leaf")] });
    const root = createTopic("root", "Root", { children: [branch] });
    const doc = createDocument([createSheet("sheet", "Sheet", root, { structure: "logic" })], { skeletonId: "classic-cards" });
    const place = new LayoutEngine().prepare(doc);
    const before = place();
    const moved = place({ topicId: branch.id, dx: -60, dy: 90 });
    const parentBox = moved.nodes.get(root.id)!.contentBox;
    const branchBox = moved.nodes.get(branch.id)!.contentBox;
    const leafBox = moved.nodes.get("leaf")!.contentBox;
    expect(moved.edges.find((edge) => edge.toId === branch.id)?.svgPath).toBe(buildBezierPath(
      { x: parentBox.x + parentBox.width, y: parentBox.y + parentBox.height / 2 },
      { x: branchBox.x, y: branchBox.y + branchBox.height / 2 }, true,
    ).svgPath);
    expect(moved.edges.find((edge) => edge.toId === "leaf")?.svgPath).toBe(buildElbowPath(
      { x: branchBox.x + branchBox.width / 2, y: branchBox.y + branchBox.height },
      { x: leafBox.x + leafBox.width / 2, y: leafBox.y }, true,
    ));
    expect(place().edges).toEqual(before.edges);
    expect(branch.manualOffset).toBeUndefined();
  });

  it.each(structures)("moves the subtree, not its siblings, in %s", (structure) => {
    const leaf = createTopic("leaf", "Leaf", { manualOffset: { dx: 4, dy: 8 } });
    const branch = createTopic("branch", "Branch", { children: [leaf], manualOffset: { dx: -10, dy: 25 } });
    const root = createTopic("root", "Root", { children: [branch, createTopic("stay", "Stay")] });
    const doc = createDocument([createSheet("sheet", "Sheet", root, { structure,
      relationships: [{ id: "link", fromId: leaf.id, toId: "stay" }],
    })]);
    const engine = new LayoutEngine();
    const place = engine.prepare(doc);
    const before = place();
    const dx = 95, dy = 140;
    const preview = place({ topicId: branch.id, dx, dy });
    branch.manualOffset = { dx: -10 + dx, dy: 25 + dy };
    const after = engine.compute(doc);
    expect(after.nodes).toEqual(preview.nodes);
    expect(after.edges).toEqual(preview.edges);
    for (const id of [branch.id, leaf.id]) {
      const { x, y } = before.nodes.get(id)!.box;
      const moved = after.nodes.get(id)!.box;
      expect(moved.x).toBeCloseTo(x + dx);
      expect(moved.y).toBeCloseTo(y + dy);
      expect(after.bounds.x + after.bounds.width).toBeGreaterThanOrEqual(moved.x + moved.width);
      expect(after.bounds.y + after.bounds.height).toBeGreaterThanOrEqual(moved.y + moved.height);
      expect(after.spatialIndex.search({ minX: moved.x, maxX: moved.x, minY: moved.y, maxY: moved.y }).map((hit) => hit.topicId)).toContain(id);
    }
    expect(after.nodes.get("stay")!.box).toEqual(before.nodes.get("stay")!.box);
    expect(after.nodes.get(root.id)!.box).toEqual(before.nodes.get(root.id)!.box);
    expect(after.relationships[0].p0.x).toBeCloseTo(before.relationships[0].p0.x + dx);
    expect(after.relationships[0].p0.y).toBeCloseTo(before.relationships[0].p0.y + dy);
    expect(after.relationships[0].p3).toEqual(before.relationships[0].p3);
  });
});
