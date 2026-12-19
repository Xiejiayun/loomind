import { describe, expect, it } from "vitest";
import {
  compositeHexOverBg, computeSheetLayout, createDocument, createSheet, createTopic, DEFAULT_THEME_CONFIG,
  exportToXMind, getTemplate, getThemePalette, importFromXMind, importLoomindBackup, JOURNAL_THEME,
  LayoutEngine, LocalImmerSyncAdapter, MindmapDocumentSchema, PALETTE_IDS, relativeLuminance,
  safeParseMindmapDocument, serializeToSvg, THEME_PRESETS, validateDocumentInvariants,
} from "../src/index.js";
import { LoroSyncAdapter } from "../src/store/loro-adapter.js";

const journal = () => getTemplate("year-journal").create();

describe("illustrated journal themes", () => {
  it("keeps older maps opt-in and validates presets and sheet overrides through both parsers", () => {
    const original = createDocument();
    expect(original.theme).toEqual(DEFAULT_THEME_CONFIG);
    expect(THEME_PRESETS).toContainEqual(original.theme);
    expect(serializeToSvg(original)).not.toContain("theme-art-");
    for (const theme of THEME_PRESETS) {
      const doc = createDocument(undefined, theme);
      expect(MindmapDocumentSchema.parse(doc).theme).toEqual(theme);
      expect(safeParseMindmapDocument(doc)).toEqual({ success: true, data: doc });
    }
    const doc = journal();
    doc.sheets[0].theme = { showIllustrations: false };
    const withExtra = { ...doc, theme: { ...doc.theme, ignored: true } };
    expect(importLoomindBackup(JSON.stringify(withExtra))).toEqual(doc);
    const reopened = importFromXMind(exportToXMind(doc));
    expect(reopened.theme).toEqual(doc.theme);
    expect(reopened.sheets[0].theme?.showIllustrations).toBe(false);
    expect(serializeToSvg(reopened)).not.toContain("theme-art-");
    const invalid = { ...doc, theme: { ...doc.theme, showIllustrations: "false" } };
    expect(safeParseMindmapDocument(invalid).success).toBe(false);
    expect(MindmapDocumentSchema.safeParse(invalid).success).toBe(false);
  });

  it("applies a sheet preset in one reversible command without modifying the topics or other sheets", () => {
    const root = createTopic("root", "Notes", {
      children: [createTopic("child", "Hand styled schedule", { style: { textColor: "#123456FF", fontSize: 19 } })],
    });
    const doc = createDocument([
      createSheet("first", "First", root, { theme: {
        canvasColor: "#EEEEEEFF", branchColors: ["#FF0000FF"], topicStyles: { mainTopic: { fontSize: 20 } },
      } }),
      createSheet("other", "Other"),
    ]);
    for (const adapter of [new LocalImmerSyncAdapter(doc), new LoroSyncAdapter(doc)]) {
      const before = adapter.getDocument();
      expect(adapter.applyCommand({ type: "theme/set", sheetId: "first", patch: JOURNAL_THEME })).toBeUndefined();
      const after = adapter.getDocument();
      expect(after.sheets[0].theme).toEqual(JOURNAL_THEME);
      expect(after.sheets[0].rootTopic).toEqual(before.sheets[0].rootTopic);
      expect(after.sheets[1]).toEqual(before.sheets[1]);
      expect(after.theme).toEqual(before.theme);
      expect(computeSheetLayout(after).nodes.get("child")).toMatchObject({
        textColor: "#123456FF", fontSize: 19, illustration: "calendar",
      });
      adapter.undo();
      expect(adapter.getDocument()).toEqual(before);
      adapter.redo();
      expect(adapter.getDocument()).toEqual(after);
      if (adapter instanceof LoroSyncAdapter) {
        expect(LoroSyncAdapter.fromSnapshot(adapter.exportSnapshot()).getDocument()).toEqual(after);
      }
    }
  });

  it("lays out six separate illustrated branches with a clear hierarchy and no overlapping topics", () => {
    const doc = journal();
    expect(validateDocumentInvariants(doc)).toEqual([]);
    const { nodes, edges } = computeSheetLayout(doc);
    expect(nodes.size).toBe(61);
    expect(nodes.get("year")).toMatchObject({ illustration: "sketchbook", fillColor: "#00000000", strokeWidth: 0 });
    const branches = doc.sheets[0].rootTopic.children.map(topic => nodes.get(topic.id)!);
    expect(branches.map(node => node.side)).toEqual(["left", "left", "left", "right", "right", "right"]);
    expect(new Set(branches.map(node => node.accentColor)).size).toBe(6);
    expect(new Set(branches.map(node => node.illustration)).size).toBe(6);
    const trunks = edges.filter(edge => edge.fromId === "year");
    expect(new Set(trunks.map(edge => edge.svgPath.split(" C ")[0])).size).toBe(6);
    const widths = ["year", "dates", "dates-0"].map(id => edges.find(edge => edge.fromId === id)!.strokeWidth);
    expect(widths[0]).toBeGreaterThan(widths[1]);
    expect(widths[1]).toBeGreaterThan(widths[2]);
    const label = nodes.get("dates-0")!;
    const detail = nodes.get("dates-0-a")!;
    expect(label.fillColor).not.toBe(detail.fillColor);
    expect(label.fontWeight).toBeGreaterThan(detail.fontWeight);
    expect(detail.accentColor).toBe(branches[0].accentColor);
    for (const { id, box } of nodes.values()) {
      const hits = [...nodes.values()].filter(other => other.id !== id &&
        other.box.x < box.x + box.width && other.box.x + other.box.width > box.x &&
        other.box.y < box.y + box.height && other.box.y + other.box.height > box.y);
      expect(hits.map(hit => hit.id), id).toEqual([]);
    }
  });

  it("keeps automatic ink legible with every palette, including custom paper and monochrome branches", () => {
    const doc = journal();
    for (const theme of [
      ...PALETTE_IDS.map(paletteId => ({ ...JOURNAL_THEME, paletteId })),
      { ...JOURNAL_THEME, canvasColor: "#0A1320FF", branchColors: ["#101010FF", "#EFEFEFFF"], rainbowBranches: false },
    ]) {
      const { canvasBg } = getThemePalette(theme);
      const { nodes } = computeSheetLayout({ ...doc, theme });
      for (const node of nodes.values()) {
        const paper = relativeLuminance(compositeHexOverBg(node.fillColor, canvasBg));
        const ink = relativeLuminance(node.textColor);
        expect((Math.max(paper, ink) + 0.05) / (Math.min(paper, ink) + 0.05), `${theme.paletteId}:${node.id}`)
          .toBeGreaterThanOrEqual(4.5);
        if (node.depth && !theme.rainbowBranches) expect(node.accentColor).toBe("#101010FF");
      }
    }
  });

  it("invalidates measurements when toggling art or replacing it with a same-size image or a sticker", () => {
    const doc = journal();
    const engine = new LayoutEngine();
    const initial = engine.compute(doc);
    const hidden = { ...doc, theme: { ...doc.theme, showIllustrations: false } };
    const dirty = { dirtyTopicIds: new Set(["year", "dates"]) };
    const plain = engine.compute(hidden, undefined, dirty);
    expect(plain.nodes.get("year")!.box.height).toBeLessThan(initial.nodes.get("year")!.box.height);
    expect(plain.nodes).toEqual(computeSheetLayout(hidden).nodes);
    expect(engine.compute(doc, undefined, dirty).nodes).toEqual(initial.nodes);
    const adapter = new LocalImmerSyncAdapter(doc);
    adapter.applyCommand({ type: "topic/setImage", sheetId: "journal", topicId: "dates",
      image: { resourceId: "photo", width: 64, height: 50, pos: "top" },
      asset: { resourceId: "photo", width: 64, height: 50, mimeType: "image/png", sha256: "photo", dataBase64: "AAAA" },
    });
    const withImage = adapter.getDocument();
    const changed = engine.compute(withImage, undefined, dirty);
    expect(changed.nodes.get("dates")?.illustration).toBeUndefined();
    expect(changed.nodes).toEqual(computeSheetLayout(withImage).nodes);
    const withSticker = journal();
    withSticker.sheets[0].rootTopic.stickerId = "rocket";
    expect(computeSheetLayout(withSticker).nodes.get("year")?.illustration).toBeUndefined();
  });

  it("embeds each decorative SVG once and never creates document assets", () => {
    const doc = journal();
    doc.sheets[0].rootTopic.children.push(createTopic("extra", "Schedule"));
    const svg = serializeToSvg(doc);
    expect(svg.match(/<defs><g id="theme-art-/g)).toHaveLength(7);
    expect(svg.match(/<use href="#theme-art-/g)).toHaveLength(8);
    expect(svg).not.toContain("<image");
    expect(doc.assets).toEqual({});
    expect(JSON.stringify(doc)).not.toContain("<svg");
  });
});
