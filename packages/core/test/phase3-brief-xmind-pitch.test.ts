import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  analyzeXMindImport,
  applyMindmapCommand,
  compileMindmapToBrief,
  createDocument,
  createSheet,
  createTopic,
  exportToXMind,
  importFromXMind,
  MindmapDocumentSchema,
  richTextToPlainText,
} from "../src/index.js";
import { LoroSyncAdapter } from "../src/store/loro-adapter.js";

describe("Phase 3 core: brief compiler, Pitch storyline persistence, and XMind diagnostics/XML fallback", () => {
  it("compiles a mind map into PRD, Decision Memo, and Meeting Minutes with tasks and citations appendix", () => {
    const doc = createDocument([
      createSheet("s1", "Edge Engine", createTopic("root", "Edge Engine", {
        subtitle: "Zero-latency architecture",
        children: [
          createTopic("b1", "Goals", {
            children: [
              createTopic("g1", "Sub-50ms p95", {
                task: { status: "todo" },
                provenance: {
                  origin: "source",
                  citations: [{ id: "c1", sourceName: "Perf Study.pdf", sourceKind: "pdf", locator: "p.7", quote: "Edge hits p95 38ms." }],
                },
              }),
            ],
          }),
          createTopic("b2", "Rollout", {
            children: [createTopic("r1", "Canary deploy", { task: { status: "done" } })],
          }),
        ],
      })),
    ]);

    const prd = compileMindmapToBrief(doc, "prd", "en");
    expect(prd).toContain("Product Requirements Document (PRD): Edge Engine");
    expect(prd).toContain("Perf Study.pdf");
    expect(prd).toContain("- [ ] Sub-50ms p95");
    expect(prd).toContain("- [x] Canary deploy");
    expect(prd).toContain("## References & Evidence");

    const memo = compileMindmapToBrief(doc, "decision-memo", "zh");
    expect(memo).toContain("决策备忘录");
    expect(memo).toContain("参考来源与证据附录");

    const minutes = compileMindmapToBrief(doc, "meeting-minutes", "en");
    expect(minutes).toContain("Meeting Minutes: Edge Engine");
  });

  it("persists Director Pitch storyline plans through reducer and Loro CRDT round-trip", () => {
    const doc = createDocument([
      createSheet("s1", "Deck", createTopic("root", "Deck", {
        children: [createTopic("b1", "First"), createTopic("b2", "Second")],
      })),
    ]);
    const plan = {
      slides: [
        { id: "p2", topicId: "b2", customTitle: "Executive Hook", includeDeepChildren: true },
        { id: "p1", topicId: "b1", hidden: true },
      ],
    };
    const { nextDoc } = applyMindmapCommand(doc, { type: "sheet/setPitchPlan", sheetId: "s1", pitchPlan: plan });
    expect(MindmapDocumentSchema.safeParse(nextDoc).success).toBe(true);
    expect(nextDoc.sheets[0].pitchPlan).toEqual(plan);

    const adapter = new LoroSyncAdapter(nextDoc);
    const restored = LoroSyncAdapter.fromSnapshot(adapter.exportSnapshot()).getDocument();
    expect(restored.sheets[0].pitchPlan).toEqual(plan);
  });

  it("analyzes modern XMind JSON workbooks and imports legacy XMind 8 content.xml archives", () => {
    const modernDoc = createDocument([
      createSheet("s1", "Modern", createTopic("root", "Modern", {
        children: [createTopic("c1", "Item", { note: { format: "markdown", text: "Note body" } })],
      })),
    ]);
    const modernZip = exportToXMind(modernDoc);
    const modernReport = analyzeXMindImport(modernZip, "en");
    expect(modernReport.format).toBe("xmind-json");
    expect(modernReport.sheetCount).toBe(1);
    expect(modernReport.topicCount).toBe(2);

    const legacyXml = `<?xml version="1.0" encoding="UTF-8"?>
<xmap-content version="2.0">
  <sheet id="sheet-legacy">
    <topic id="root-legacy">
      <title>Legacy Strategy</title>
      <children>
        <topics type="attached">
          <topic id="child-1">
            <title>Pillar Alpha</title>
            <notes><plain>Imported XML note</plain></notes>
            <labels><label>Core</label></labels>
          </topic>
        </topics>
      </children>
    </topic>
    <title>Legacy Sheet</title>
  </sheet>
</xmap-content>`;
    const legacyZip = zipSync({ "content.xml": strToU8(legacyXml) });
    const legacyReport = analyzeXMindImport(legacyZip, "en");
    expect(legacyReport.format).toBe("xmind-xml-legacy");
    expect(legacyReport.topicCount).toBe(2);
    expect(legacyReport.downgraded.length).toBeGreaterThan(0);

    const imported = importFromXMind(legacyZip);
    expect(MindmapDocumentSchema.safeParse(imported).success).toBe(true);
    expect(richTextToPlainText(imported.sheets[0].rootTopic.title)).toBe("Legacy Strategy");
    expect(richTextToPlainText(imported.sheets[0].rootTopic.children[0].title)).toBe("Pillar Alpha");
    expect(imported.sheets[0].rootTopic.children[0].note?.text).toBe("Imported XML note");
    expect(imported.sheets[0].rootTopic.children[0].labels).toEqual(["Core"]);
  });
});
