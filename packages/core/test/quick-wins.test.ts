import { createHash } from "node:crypto";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  analyzeXMindImport,
  applyMindmapCommand,
  compileMindmapToBrief,
  compileSmartPitchDeck,
  computeSheetLayout,
  createDocument,
  createRichText,
  createSheet,
  createTopic,
  diffMindmapDocuments,
  exportToOpml,
  exportToXMind,
  HeadlessTextMeasurer,
  importFromMarkdown,
  importFromOpml,
  importFromXMind,
  LayoutEngine,
  measureTopicBox,
  MindmapDocumentSchema,
  renderSubtreeToSvg,
  richTextToPlainText,
  safeParseMindmapDocument,
  serializeToSvg,
  SKELETON_LIST,
  validateDocumentInvariants,
  type MindmapCommand,
} from "../src/index.js";

const SAMPLE_TOKEN = SKELETON_LIST[0].depth1;

describe("Core quick wins: layout fidelity, I/O codecs, reducer caching, diff & pitch subtree SVG", () => {
  it("measures Hiragana, Katakana, and Hangul as wide CJK characters in HeadlessTextMeasurer", () => {
    const measurer = new HeadlessTextMeasurer();
    const opts = { fontSize: 14, fontWeight: 400, maxWidth: 400 };
    const latin = measurer.measurePlainText("abcdefghij", opts);
    const hiragana = measurer.measurePlainText("あいうえおかきくけこ", opts);
    const katakana = measurer.measurePlainText("アイウエオカキクケコ", opts);
    const hangul = measurer.measurePlainText("가나다라마바사아자차", opts);
    const han = measurer.measurePlainText("一二三四五六七八九十", opts);

    expect(hiragana.width).toBe(han.width);
    expect(katakana.width).toBe(han.width);
    expect(hangul.width).toBe(han.width);
    expect(hiragana.width).toBeGreaterThan(latin.width * 1.4);
  });

  it("reserves width for provenance citation badges and re-measures when citations are added", () => {
    const measurer = new HeadlessTextMeasurer();
    const plain = createTopic("t1", "Short");
    const cited = createTopic("t1", "Short", {
      provenance: {
        origin: "source",
        citations: [
          { id: "c1", sourceName: "Report.pdf", sourceKind: "pdf", locator: "p.14" },
          { id: "c2", sourceName: "Annex.pdf", sourceKind: "pdf", locator: "p.22" },
        ],
      },
    });

    const plainBox = measureTopicBox(plain, SAMPLE_TOKEN, measurer, false);
    const citedBox = measureTopicBox(cited, SAMPLE_TOKEN, measurer, false);
    expect(citedBox.contentWidth).toBeGreaterThan(plainBox.contentWidth + 20);

    // Cached LayoutEngine instance must re-measure when provenance citations are added to a previously plain topic
    const engine = new LayoutEngine(measurer);
    const doc1 = createDocument([createSheet("s1", "S", createTopic("root", "Root", { children: [plain] }))]);
    const layout1 = engine.compute(doc1);
    const doc2 = createDocument([createSheet("s1", "S", createTopic("root", "Root", { children: [cited] }))]);
    const layout2 = engine.compute(doc2);
    expect(layout2.nodes.get("t1")!.contentBox.width).toBeGreaterThan(layout1.nodes.get("t1")!.contentBox.width + 20);
  });

  it("propagates strokeDash onto LayoutNode and emits stroke-dasharray, measured badges, and link marks in SVG", () => {
    const linkedTitle = {
      type: "doc" as const,
      content: [
        {
          type: "paragraph" as const,
          content: [
            { type: "text" as const, text: "See " },
            {
              type: "text" as const,
              text: "Loomind Docs",
              marks: [{ type: "link" as const, attrs: { href: "https://loomind.example/docs" } }],
            },
          ],
        },
      ],
    };

    const dashedChild = createTopic("c1", "Dashed Node", {
      edgeLabel: "日本語エッジラベル",
      style: { strokeColor: "#2563EBFF", strokeWidth: 2, strokeDash: "dashed" },
    });
    const dottedChild = createTopic("c2", "Dotted Diamond", {
      shape: "diamond",
      style: { strokeColor: "#10B981FF", strokeWidth: 2, strokeDash: "dotted" },
    });
    const root = createTopic("root", linkedTitle, { children: [dashedChild, dottedChild] });
    const sheet = createSheet("s1", "SVG Fidelity", root, {
      boundaries: [
        { id: "b1", target: { kind: "subtree", topicId: "c1" }, shape: "rounded", title: "日本語バウンダリ" },
      ],
      relationships: [
        { id: "r1", fromId: "c1", toId: "c2", title: "한국어관계라벨" },
      ],
    });
    const doc = createDocument([sheet]);
    const layout = computeSheetLayout(doc);

    expect(layout.nodes.get("c1")?.strokeDash).toBe("dashed");
    expect(layout.nodes.get("c2")?.strokeDash).toBe("dotted");

    // Boundary badge box uses TextMeasurer (CJK wide chars are wider than charCount*10 heuristic)
    const boundaryBadge = layout.boundaries[0].badgeBox!;
    const expectedBoundaryTextW = new HeadlessTextMeasurer().measurePlainText("日本語バウンダリ", {
      fontSize: 11,
      fontWeight: 600,
      maxWidth: 320,
    }).width;
    expect(boundaryBadge.width).toBe(Math.max(44, Math.ceil(expectedBoundaryTextW) + 18));

    const svg = serializeToSvg(doc, { layout });
    expect(svg).toContain('stroke-dasharray="6 4"');
    expect(svg).toContain('stroke-dasharray="2 3"');
    expect(svg).toContain('href="https://loomind.example/docs"');
    expect(svg).toContain('text-decoration="underline"');

    // Edge & relationship pill widths reflect CJK wide text measurement rather than narrow ASCII char heuristics
    const expectedEdgeW = Math.max(
      36,
      Math.ceil(new HeadlessTextMeasurer().measurePlainText("日本語エッジラベル", { fontSize: 10, fontWeight: 600, maxWidth: 260 }).width) + 14,
    );
    expect(svg).toContain(`width="${expectedEdgeW}" height="18" rx="5"`);

    const expectedRelW = Math.max(
      44,
      Math.ceil(new HeadlessTextMeasurer().measurePlainText("한국어관계라벨", { fontSize: 10.5, fontWeight: 500, maxWidth: 260 }).width) + 16,
    );
    expect(svg).toContain(`width="${expectedRelW}" height="20" rx="6"`);
  });

  it("imports ordered lists and fenced code blocks cleanly from Markdown", () => {
    const md = [
      "# Release Checklist",
      "## Backend",
      "1. Run migrations",
      "   1) Check backup",
      "   2) Apply schema",
      "```sql",
      "ALTER TABLE maps ADD COLUMN rev INT;",
      "```",
      "2. [x] Verify metrics",
      "3) [~] Canary rollout",
    ].join("\n");

    const doc = importFromMarkdown(md);
    expect(MindmapDocumentSchema.safeParse(doc).success).toBe(true);
    expect(validateDocumentInvariants(doc)).toEqual([]);

    const backend = doc.sheets[0].rootTopic.children[0];
    expect(richTextToPlainText(backend.title)).toBe("Backend");
    expect(backend.children.map((c) => richTextToPlainText(c.title))).toEqual([
      "Run migrations",
      "Verify metrics",
      "Canary rollout",
    ]);
    expect(backend.children[0].children.map((c) => richTextToPlainText(c.title))).toEqual([
      "Check backup",
      "Apply schema",
    ]);
    // Code block accumulated into note of "Apply schema" without turning SQL lines into topics
    expect(backend.children[0].children[1].note?.text).toContain("```sql\nALTER TABLE maps ADD COLUMN rev INT;\n```");
    expect(backend.children[1].task?.status).toBe("done");
    expect(backend.children[2].task?.status).toBe("in_progress");
  });

  it("round-trips sanitized url, _subtitle, and _labels in OPML while stripping unsafe URLs", () => {
    const doc = createDocument([
      createSheet(
        "s1",
        "OPML Rich",
        createTopic("root", "Root", {
          subtitle: "Executive overview",
          labels: ["Core", "Q3"],
          children: [
            createTopic("c1", "Docs", {
              href: { kind: "url", target: "https://loomind.example/guide" },
              subtitle: "Reference guide",
              labels: ["Docs", "Public"],
            }),
            createTopic("c2", "Internal Link", {
              href: { kind: "topic", target: "c1" },
            }),
          ],
        }),
      ),
    ]);

    const xml = exportToOpml(doc);
    expect(xml).toContain('url="https://loomind.example/guide"');
    expect(xml).toContain('_subtitle="Reference guide"');
    expect(xml).toContain('_labels="Docs, Public"');

    const imported = importFromOpml(xml);
    const root = imported.sheets[0].rootTopic;
    expect(root.subtitle).toBe("Executive overview");
    expect(root.labels).toEqual(["Core", "Q3"]);
    expect(root.children[0].href).toEqual({ kind: "url", target: "https://loomind.example/guide" });
    expect(root.children[0].subtitle).toBe("Reference guide");
    expect(root.children[0].labels).toEqual(["Docs", "Public"]);
    expect(root.children[1].href).toBeUndefined();

    // Unsafe URLs in external OPML must be sanitized away
    const hostileOpml = `<?xml version="1.0"?><opml version="2.0"><body><outline text="Unsafe" url="javascript:alert(1)" _subtitle="Sub" _labels="A, B" /></body></opml>`;
    const safeDoc = importFromOpml(hostileOpml);
    expect(safeDoc.sheets[0].rootTopic.href).toBeUndefined();
    expect(safeDoc.sheets[0].rootTopic.subtitle).toBe("Sub");
    expect(safeDoc.sheets[0].rootTopic.labels).toEqual(["A", "B"]);
  });

  it("persists manualOffset, customWidth, stickerId, pitchPlan, and pitchDeck in XMind and guards malformed JSON in analyzeXMindImport", () => {
    const baseDoc = createDocument([
      createSheet(
        "s1",
        "XMind Extended",
        createTopic("root", "Strategy", {
          children: [
            createTopic("b1", "Growth", {
              manualOffset: { dx: 42, dy: -18 },
              customWidth: 260,
              stickerId: "rocket",
              children: [createTopic("b1a", "Retention"), createTopic("b1b", "Activation")],
            }),
            createTopic("b2", "Platform", {
              children: [createTopic("b2a", "Reliability")],
            }),
          ],
        }),
      ),
    ]);

    const pitchDeck = compileSmartPitchDeck(baseDoc, { locale: "en" });
    const pitchPlan = {
      slides: [{ id: "p1", topicId: "b1", customTitle: "Growth Engine", includeDeepChildren: true }],
    };
    baseDoc.sheets[0].pitchPlan = pitchPlan;
    baseDoc.sheets[0].pitchDeck = pitchDeck;

    const imported = importFromXMind(exportToXMind(baseDoc));
    expect(MindmapDocumentSchema.safeParse(imported).success).toBe(true);
    expect(validateDocumentInvariants(imported)).toEqual([]);

    const b1 = imported.sheets[0].rootTopic.children[0];
    expect(b1.manualOffset).toEqual({ dx: 42, dy: -18 });
    expect(b1.customWidth).toBe(260);
    expect(b1.stickerId).toBe("rocket");
    expect(imported.sheets[0].pitchPlan).toEqual(pitchPlan);
    expect(imported.sheets[0].pitchDeck).toEqual(pitchDeck);

    // analyzeXMindImport must throw clean controlled error on malformed content.json
    const badJsonZip = zipSync({ "content.json": strToU8("{not-valid-json") });
    expect(() => analyzeXMindImport(badJsonZip, "en")).toThrow(/malformed content\.json/i);
  });

  it("includes sheet.floatingTopics (section, tasks, and citations) in compileMindmapToBrief", () => {
    const doc = createDocument([
      createSheet(
        "s1",
        "Brief Test",
        createTopic("root", "Launch Brief", {
          children: [createTopic("b1", "Core Scope")],
        }),
        {
          floatingTopics: [
            createTopic("f1", "Open Legal Question", {
              task: { status: "todo", owner: "Counsel", priority: 1 },
              provenance: {
                origin: "source",
                citations: [{ id: "fc1", sourceName: "Compliance Memo.pdf", sourceKind: "pdf", locator: "p.3" }],
              },
            }),
          ],
        },
      ),
    ]);

    const briefEn = compileMindmapToBrief(doc, "prd", "en");
    expect(briefEn).toContain("## Floating Notes & Topics");
    expect(briefEn).toContain("Open Legal Question");
    expect(briefEn).toContain("- [ ] Open Legal Question (P1 · @Counsel)");
    expect(briefEn).toContain("Compliance Memo.pdf");

    const briefZh = compileMindmapToBrief(doc, "decision-memo", "zh");
    expect(briefZh).toContain("## 自由主题与补充笔记");
    expect(briefZh).toContain("Open Legal Question");
  });

  it("distributes extraW to the last hierarchy column in treeTable when !hasProperties and root is wider than columns", () => {
    const wideRootTitle = "A Very Wide Root Title That Exceeds Single Narrow Hierarchy Column Width Significantly";
    const doc = createDocument([
      createSheet(
        "tt",
        "Wide Root",
        createTopic("root", wideRootTitle, {
          customWidth: 520,
          children: [
            createTopic("c1", "A", { children: [createTopic("c1a", "A1")] }),
            createTopic("c2", "B"),
          ],
        }),
        { structure: "treeTable" },
      ),
    ]);

    const layout = computeSheetLayout(doc);
    const outerEdge = layout.edges.find((e) => e.id === "tt-outer:root");
    const tintEdge = layout.edges.find((e) => e.id === "tt-tint:c2");
    expect(outerEdge?.bounds).toBeDefined();
    expect(tintEdge?.bounds).toBeDefined();
    // Leaf c2 spans from tableLeft to tableRight, matching the outer border width
    expect(tintEdge!.bounds!.x + tintEdge!.bounds!.width).toBeCloseTo(
      outerEdge!.bounds!.x + outerEdge!.bounds!.width,
      1,
    );
    // And total width accommodates the wide root
    expect(outerEdge!.bounds!.width).toBeGreaterThanOrEqual(520);
  });

  it("caches document entity IDs for O(1) topic/addChild validation and unifies VALID_FONT_FAMILY_RE with schema/fast-validate", () => {
    const doc = createDocument([createSheet("s1", "Perf", createTopic("root", "Root"))]);
    const commands: MindmapCommand[] = Array.from({ length: 100 }, (_, i) => ({
      type: "topic/addChild",
      sheetId: "s1",
      parentId: "root",
      newId: `node-${i}`,
      title: createRichText(`Node ${i}`),
    }));

    const batchRes = applyMindmapCommand(doc, { type: "batch", commands });
    expect(batchRes.rejected).toBeUndefined();
    expect(batchRes.nextDoc.sheets[0].rootTopic.children).toHaveLength(100);

    // Duplicate ID inside batch is still caught cleanly and rolls back atomically
    const dupBatch = applyMindmapCommand(doc, {
      type: "batch",
      commands: [
        { type: "topic/addChild", sheetId: "s1", parentId: "root", newId: "dup-1", title: createRichText("A") },
        { type: "topic/addChild", sheetId: "s1", parentId: "root", newId: "dup-1", title: createRichText("B") },
      ],
    });
    expect(dupBatch.rejected?.code).toBe("INVALID_COMMAND");
    expect(dupBatch.nextDoc).toBe(doc);

    // Duplicate ID against previously committed doc is still caught via WeakMap cache
    const dupSingle = applyMindmapCommand(batchRes.nextDoc, {
      type: "topic/addChild",
      sheetId: "s1",
      parentId: "root",
      newId: "node-42",
    });
    expect(dupSingle.rejected?.code).toBe("INVALID_COMMAND");

    // Non-tombstoned removals (clearing/replacing callouts) keep cached entity IDs in exact parity
    // with collectAllDocEntityIds(nextDoc), allowing re-use both across commands and inside a batch.
    const withCallout = applyMindmapCommand(batchRes.nextDoc, {
      type: "topic/setCallout",
      sheetId: "s1",
      topicId: "node-0",
      callout: { id: "co-temp", title: createRichText("Temp") },
    });
    expect(withCallout.rejected).toBeUndefined();
    const clearedCallout = applyMindmapCommand(withCallout.nextDoc, {
      type: "topic/setCallout",
      sheetId: "s1",
      topicId: "node-0",
      callout: null,
    });
    expect(clearedCallout.rejected).toBeUndefined();
    const reusedAfterClear = applyMindmapCommand(clearedCallout.nextDoc, {
      type: "topic/setCallout",
      sheetId: "s1",
      topicId: "node-1",
      callout: { id: "co-temp", title: createRichText("Reused") },
    });
    expect(reusedAfterClear.rejected).toBeUndefined();

    // Same parity inside a single batch: replace callout ID then immediately reuse the displaced ID
    const batchSwapReuse = applyMindmapCommand(reusedAfterClear.nextDoc, {
      type: "batch",
      commands: [
        {
          type: "topic/setCallout",
          sheetId: "s1",
          topicId: "node-1",
          callout: { id: "co-new", title: createRichText("Replaced") },
        },
        {
          type: "topic/setCallout",
          sheetId: "s1",
          topicId: "node-2",
          callout: { id: "co-temp", title: createRichText("Moved to node-2") },
        },
      ],
    });
    expect(batchSwapReuse.rejected).toBeUndefined();
    expect(batchSwapReuse.nextDoc.sheets[0].rootTopic.children[2].callout?.id).toBe("co-temp");

    // Tombstoned removals (e.g. boundary/remove) stay rejected via deletedIds
    const withBoundary = applyMindmapCommand(batchSwapReuse.nextDoc, {
      type: "boundary/upsert",
      sheetId: "s1",
      boundary: { id: "bnd-1", target: { kind: "subtree", topicId: "node-0" }, shape: "rounded" },
    });
    expect(withBoundary.rejected).toBeUndefined();
    const removedBoundary = applyMindmapCommand(withBoundary.nextDoc, {
      type: "boundary/remove",
      sheetId: "s1",
      boundaryId: "bnd-1",
    });
    expect(removedBoundary.rejected).toBeUndefined();
    const reuseDeletedBoundary = applyMindmapCommand(removedBoundary.nextDoc, {
      type: "boundary/upsert",
      sheetId: "s1",
      boundary: { id: "bnd-1", target: { kind: "subtree", topicId: "node-0" }, shape: "rounded" },
    });
    expect(reuseDeletedBoundary.rejected?.code).toBe("INVALID_COMMAND");

    // Summary update swapping nested summary topic ID rebuilds cache cleanly
    const withSummary = applyMindmapCommand(removedBoundary.nextDoc, {
      type: "summary/upsert",
      sheetId: "s1",
      summary: {
        id: "sum-1",
        parentId: "root",
        startIndex: 0,
        endIndex: 1,
        brace: "curly",
        topic: createTopic("sumt-old", "Summary Old"),
      },
    });
    expect(withSummary.rejected).toBeUndefined();
    const updatedSummary = applyMindmapCommand(withSummary.nextDoc, {
      type: "summary/upsert",
      sheetId: "s1",
      summary: {
        id: "sum-1",
        parentId: "root",
        startIndex: 0,
        endIndex: 1,
        brace: "curly",
        topic: createTopic("sumt-new", "Summary New"),
      },
    });
    expect(updatedSummary.rejected).toBeUndefined();
    // Vanished summary topic IDs are tombstoned in deletedIds so they cannot be reused
    expect(updatedSummary.nextDoc.deletedIds).toContain("sumt-old");
    const reuseOldSummaryTopicId = applyMindmapCommand(updatedSummary.nextDoc, {
      type: "topic/addChild",
      sheetId: "s1",
      parentId: "root",
      newId: "sumt-old",
      title: createRichText("Reused Old Summary Topic ID"),
    });
    expect(reuseOldSummaryTopicId.rejected?.code).toBe("INVALID_COMMAND");
    const dupNewSummaryTopicId = applyMindmapCommand(updatedSummary.nextDoc, {
      type: "topic/addChild",
      sheetId: "s1",
      parentId: "root",
      newId: "sumt-new",
      title: createRichText("Collides with Active Summary Topic"),
    });
    expect(dupNewSummaryTopicId.rejected?.code).toBe("INVALID_COMMAND");

    // Unified fontFamily accepts underscores, combining marks, and stacks > 120 chars up to 256 chars
    const longValidFont = `"Noto_Sans_SC", "PingFang SC", ${"Helvetica Neue, ".repeat(8)}sans-serif`;
    expect(longValidFont.length).toBeGreaterThan(120);
    expect(longValidFont.length).toBeLessThanOrEqual(256);
    const styled = applyMindmapCommand(doc, {
      type: "topic/setStyle",
      sheetId: "s1",
      topicIds: ["root"],
      style: { fontFamily: longValidFont },
    });
    expect(styled.nextDoc.sheets[0].rootTopic.style?.fontFamily).toBe(longValidFont);
    expect(MindmapDocumentSchema.safeParse(styled.nextDoc).success).toBe(true);
    expect(safeParseMindmapDocument(styled.nextDoc).success).toBe(true);
  });

  it("detects sheet.pitchDeck, sheet.theme, image dimensions/pos, stickerId, and direction in diffMindmapDocuments", () => {
    const v1 = createDocument([
      createSheet(
        "s1",
        "Diff Test",
        createTopic("root", "Root", {
          children: [
            createTopic("t1", "Topic 1", {
              image: { resourceId: "img-1", width: 100, height: 80, pos: "top" },
              stickerId: "star",
              direction: "right",
            }),
          ],
        }),
      ),
    ]);
    const v2 = structuredClone(v1);
    v2.sheets[0].rootTopic.children[0].image = { resourceId: "img-1", width: 200, height: 120, pos: "left" };
    v2.sheets[0].rootTopic.children[0].stickerId = "rocket";
    v2.sheets[0].rootTopic.children[0].direction = "left";
    v2.sheets[0].theme = { paletteId: "aurora" };
    v2.sheets[0].pitchDeck = compileSmartPitchDeck(v1, { locale: "en" });

    const diff = diffMindmapDocuments(v1, v2);
    const t1Diff = diff.modified.find((m) => m.topicId === "t1");
    expect(t1Diff?.changedFields).toEqual(expect.arrayContaining(["image", "style"]));
    expect(diff.sheetChanges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "theme", change: "added" }),
        expect.objectContaining({ kind: "pitchDeck", change: "added" }),
      ]),
    );
  });

  it("embeds virtualDoc.assets by default in renderSubtreeToSvg and allows opting out via embedImages: false", () => {
    const svgBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="10" fill="blue"/></svg>');
    const doc = createDocument([
      createSheet(
        "s1",
        "Spotlight",
        createTopic("root", "Root", {
          children: [
            createTopic("branch", "Visual Branch", {
              image: { resourceId: "icon-1", width: 24, height: 24, pos: "left" },
              children: [createTopic("leaf", "Detail")],
            }),
          ],
        }),
      ),
    ]);
    doc.assets["icon-1"] = {
      resourceId: "icon-1",
      mimeType: "image/svg+xml",
      width: 24,
      height: 24,
      sha256: createHash("sha256").update(svgBytes).digest("hex"),
      dataBase64: svgBytes.toString("base64"),
    };

    const withImages = renderSubtreeToSvg(doc, "branch");
    expect(withImages).toContain("data:image/svg+xml;base64,");
    expect(withImages).toContain('<use href="#thumbnail-image-0"');

    const withoutImages = renderSubtreeToSvg(doc, "branch", { embedImages: false });
    expect(withoutImages).not.toContain("data:image/svg+xml;base64,");
  });
});
