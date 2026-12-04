import { describe, expect, it } from "vitest";
import {
  applyMindmapCommand,
  createDocument,
  createRichText,
  createSheet,
  createTopic,
  diffMindmapDocuments,
  getExportFidelityReport,
  MindmapDocumentSchema,
  serializeToSvg,
} from "../src/index.js";
import { LoroSyncAdapter } from "../src/store/loro-adapter.js";

describe("Phase 1 core: provenance, structural diff, export fidelity, and equation SVG", () => {
  it("persists topic provenance through reducer, schema validation, and Loro CRDT round-trip while stripping unsafe URLs", () => {
    const root = createTopic("root", "Evidence Map", {
      children: [createTopic("claim-1", "Edge latency drops 40%")],
    });
    const doc = createDocument([createSheet("s1", "Evidence Map", root)]);

    const { nextDoc } = applyMindmapCommand(doc, {
      type: "topic/setProvenance",
      sheetId: "s1",
      topicId: "claim-1",
      provenance: {
        origin: "source",
        citations: [
          {
            id: "c1",
            sourceName: "Q4 Benchmark.pdf",
            sourceKind: "pdf",
            locator: "p.14",
            page: 14,
            quote: "Measured median TTFB decreased by 40% after edge caching.",
            url: "https://loomind.example/bench.pdf",
          },
          {
            id: "c2",
            sourceName: "Bad Link",
            sourceKind: "web",
            url: "javascript:alert(1)",
          },
        ],
      },
    });

    expect(MindmapDocumentSchema.safeParse(nextDoc).success).toBe(true);
    const prov = nextDoc.sheets[0].rootTopic.children[0].provenance;
    expect(prov?.origin).toBe("source");
    expect(prov?.citations).toHaveLength(2);
    expect(prov?.citations?.[0].locator).toBe("p.14");
    expect(prov?.citations?.[0].url).toBe("https://loomind.example/bench.pdf");
    expect(prov?.citations?.[1].url).toBeUndefined();

    const adapter = new LoroSyncAdapter(nextDoc);
    const clone = LoroSyncAdapter.fromSnapshot(adapter.exportSnapshot());
    expect(clone.getDocument().sheets[0].rootTopic.children[0].provenance).toEqual(prov);
  });

  it("computes accurate topic-level diffs between document revisions", () => {
    const v1 = createDocument([
      createSheet("s1", "Roadmap", createTopic("root", "Roadmap", {
        children: [
          createTopic("t1", "Alpha"),
          createTopic("t2", "Beta", { note: { format: "markdown", text: "v1 note" } }),
        ],
      })),
    ]);
    const v2 = createDocument([
      createSheet("s1", "Roadmap", createTopic("root", "Roadmap", {
        children: [
          createTopic("t2", "Beta Renamed", { note: { format: "markdown", text: "v2 note" } }),
          createTopic("t3", "Gamma"),
        ],
      })),
    ]);

    const diff = diffMindmapDocuments(v1, v2);
    expect(diff.added.map((e) => e.topicId)).toEqual(["t3"]);
    expect(diff.removed.map((e) => e.topicId)).toEqual(["t1"]);
    expect(diff.modified).toHaveLength(1);
    expect(diff.modified[0].topicId).toBe("t2");
    expect(diff.modified[0].changedFields).toEqual(expect.arrayContaining(["title", "note"]));
    expect(diff.unchangedCount).toBe(1);
  });

  it("produces honest export fidelity reports per format and renders long equations without 80-char silent truncation", () => {
    const longLatex = "\\sum_{i=1}^{n} \\frac{\\alpha_i + \\beta_i}{\\sigma_i} \\leq \\infty + x_1 + x_2 + x_3 + x_4 + x_5 + x_6 + x_7 + x_8 + x_9 + x_{10}";
    const doc = createDocument([
      createSheet("s1", "Math", createTopic("root", createRichText("Math"), {
        children: [
          createTopic("eq1", "Equation Node", {
            equation: { latex: longLatex },
            note: { format: "markdown", text: "Detailed derivation" },
            provenance: { origin: "source", citations: [{ id: "c1", sourceName: "Paper", sourceKind: "pdf", page: 2 }] },
          }),
        ],
      })),
    ]);

    const jsonReport = getExportFidelityReport(doc, "json", "en");
    expect(jsonReport.lossless).toBe(true);

    const pdfReport = getExportFidelityReport(doc, "pdf", "en");
    expect(pdfReport.lossless).toBe(false);
    expect(pdfReport.items.some((i) => i.level === "degraded")).toBe(true);
    expect(pdfReport.items.some((i) => i.level === "omitted")).toBe(true);

    const svg = serializeToSvg(doc);
    expect(svg).toContain("∑");
    expect(svg).toContain("∞");
    expect(svg).toContain("x_{10}");
  });
});
