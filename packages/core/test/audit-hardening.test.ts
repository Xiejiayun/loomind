import { describe, expect, it, vi } from "vitest";
import { strToU8, zipSync } from "fflate";
import {
  applyMindmapCommand,
  compileSmartPitchDeck,
  createDocument,
  createRichText,
  createSheet,
  createTopic,
  diffMindmapDocuments,
  exportToMarkdown,
  exportToXMind,
  getExportFidelityReport,
  importFromMarkdown,
  importFromOpml,
  importFromXMind,
  isSafeExternalAssetUrl,
  isSafeSvgContent,
  LayoutEngine,
  LocalImmerSyncAdapter,
  MAX_EQUATION_LATEX_LENGTH,
  MindmapDocumentSchema,
  safeParseMindmapDocument,
  serializeToSvg,
  updateRichTextPlainText,
  validateDocumentInvariants,
} from "../src/index.js";
import { LoroSyncAdapter } from "../src/store/loro-adapter.js";

describe("Core audit hardening regressions", () => {
  it("closes all SVG sanitizer bypass vectors (CSS url whitespace, CDATA </style>, entity-split SMIL values, relative refs, image-set)", () => {
    expect(
      isSafeSvgContent('<svg xmlns="http://www.w3.org/2000/svg"><rect style=\'fill:url(" https://evil.example/a")\'/></svg>'),
    ).toBe(false);
    expect(
      isSafeSvgContent('<svg xmlns="http://www.w3.org/2000/svg"><style><![CDATA[/*</style>*/ @import "https://evil.example/a.css";]]></style></svg>'),
    ).toBe(false);
    expect(
      isSafeSvgContent('<svg xmlns="http://www.w3.org/2000/svg"><animate attributeName="x" values="&#x6a;avascript:alert(1)"/></svg>'),
    ).toBe(false);
    expect(
      isSafeSvgContent('<svg xmlns="http://www.w3.org/2000/svg"><image href="/api/secret.png" width="10" height="10"/></svg>'),
    ).toBe(false);
    expect(
      isSafeSvgContent('<svg xmlns="http://www.w3.org/2000/svg"><use href="evil.svg#x"/></svg>'),
    ).toBe(false);
    expect(
      isSafeSvgContent('<svg xmlns="http://www.w3.org/2000/svg"><rect style=\'background:image-set("https://evil.example/x.png" 1x)\'/></svg>'),
    ).toBe(false);
    expect(
      isSafeSvgContent('<svg xmlns="http://www.w3.org/2000/svg" xml:base="https://evil.example/"><use href="#ok"/></svg>'),
    ).toBe(false);
    // Safe internal fragment use and static CSS remain allowed
    expect(
      isSafeSvgContent('<svg xmlns="http://www.w3.org/2000/svg"><defs><g id="ok"/></defs><use href="#ok"/></svg>'),
    ).toBe(true);
  });

  it("enforces reducer safety: SVG content validation, ID uniqueness, href ID checks, style clamping, equation length, boundary/summary/rel validation, and clean key deletion", () => {
    const doc = createDocument([
      createSheet("s1", "Map", createTopic("root", "Root", { children: [createTopic("c1", "Child")] })),
    ]);

    // Unsafe SVG rejected by topic/setImage
    const badSvgAsset = {
      resourceId: "svg-xss",
      mimeType: "image/svg+xml" as const,
      width: 20,
      height: 20,
      sha256: "0".repeat(64),
      dataBase64: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString("base64"),
    };
    const imgReject = applyMindmapCommand(doc, {
      type: "topic/setImage",
      sheetId: "s1",
      topicId: "c1",
      image: { resourceId: "svg-xss", width: 20, height: 20, pos: "top" },
      asset: badSvgAsset,
    });
    expect(imgReject.rejected?.code).toBe("INVALID_COMMAND");

    // Unsafe SVG also rejected by topic/insertSubtrees
    const subtreeImgReject = applyMindmapCommand(doc, {
      type: "topic/insertSubtrees",
      sheetId: "s1",
      parentId: "root",
      topics: [createTopic("c2", "With Bad SVG", { image: { resourceId: "svg-xss", width: 20, height: 20, pos: "top" } })],
      assets: { "svg-xss": badSvgAsset },
    });
    expect(subtreeImgReject.rejected?.code).toBe("INVALID_COMMAND");

    // Duplicate ID rejected by topic/addChild
    const dupReject = applyMindmapCommand(doc, {
      type: "topic/addChild",
      sheetId: "s1",
      parentId: "root",
      newId: "c1",
    });
    expect(dupReject.rejected?.code).toBe("INVALID_COMMAND");

    // Invalid internal href target rejected by topic/setHref
    const badHref = applyMindmapCommand(doc, {
      type: "topic/setHref",
      sheetId: "s1",
      topicId: "c1",
      href: { kind: "topic", target: "bad id with spaces!" },
    });
    expect(badHref.rejected?.code).toBe("INVALID_HREF");

    // Oversized equation rejected by topic/setEquation
    const badEq = applyMindmapCommand(doc, {
      type: "topic/setEquation",
      sheetId: "s1",
      topicId: "c1",
      latex: "x".repeat(MAX_EQUATION_LATEX_LENGTH + 1),
    });
    expect(badEq.rejected?.code).toBe("INVALID_COMMAND");

    // Out-of-bounds boundary, summary, and dangling relationship rejected
    const badBoundary = applyMindmapCommand(doc, {
      type: "boundary/upsert",
      sheetId: "s1",
      boundary: { id: "b-bad", target: { kind: "range", parentId: "root", startIndex: 0, endIndex: 5 }, shape: "rounded" },
    });
    expect(badBoundary.rejected?.code).toBe("INVALID_COMMAND");

    const badSummary = applyMindmapCommand(doc, {
      type: "summary/upsert",
      sheetId: "s1",
      summary: { id: "sum-bad", parentId: "root", startIndex: 0, endIndex: 5, brace: "curly", topic: createTopic("st1", "S") },
    });
    expect(badSummary.rejected?.code).toBe("SUMMARY_RANGE_BROKEN");

    const badRel = applyMindmapCommand(doc, {
      type: "relationship/upsert",
      sheetId: "s1",
      relationship: { id: "rel-bad", fromId: "c1", toId: "missing-node" },
    });
    expect(badRel.rejected?.code).toBe("INVALID_COMMAND");

    // Out-of-range fontSize/strokeWidth clamped and unsafe fontFamily stripped
    const styled = applyMindmapCommand(doc, {
      type: "topic/setStyle",
      sheetId: "s1",
      topicIds: ["c1"],
      style: { fontSize: 999, strokeWidth: -5, fontFamily: "Arial; background:url(x)" },
    });
    expect(styled.nextDoc.sheets[0].rootTopic.children[0].style?.fontSize).toBe(48);
    expect(styled.nextDoc.sheets[0].rootTopic.children[0].style?.strokeWidth).toBe(0);
    expect(styled.nextDoc.sheets[0].rootTopic.children[0].style?.fontFamily).toBeUndefined();

    // Clearing labels/markers deletes own keys rather than setting `undefined`
    const withLabels = applyMindmapCommand(doc, { type: "topic/setLabels", sheetId: "s1", topicId: "c1", labels: ["tag"] }).nextDoc;
    const clearedLabels = applyMindmapCommand(withLabels, { type: "topic/setLabels", sheetId: "s1", topicId: "c1", labels: [] }).nextDoc;
    expect(Object.hasOwn(clearedLabels.sheets[0].rootTopic.children[0], "labels")).toBe(false);

    const withMarker = applyMindmapCommand(doc, { type: "topic/toggleMarker", sheetId: "s1", topicId: "c1", marker: "flag:red" }).nextDoc;
    const clearedMarker = applyMindmapCommand(withMarker, { type: "topic/toggleMarker", sheetId: "s1", topicId: "c1", marker: "flag:red" }).nextDoc;
    expect(Object.hasOwn(clearedMarker.sheets[0].rootTopic.children[0], "markers")).toBe(false);

    // InlineAsset externalUrl rejects mailto: and path traversal in both fast-validate and Zod schema
    expect(isSafeExternalAssetUrl("mailto:user@example.com")).toBe(false);
    expect(isSafeExternalAssetUrl("/api/mindmaps/../../secrets")).toBe(false);
    expect(isSafeExternalAssetUrl("/api/mindmaps/map-1/assets/img-1")).toBe(true);
    expect(isSafeExternalAssetUrl("https://cdn.example.com/a.png")).toBe(true);
    const longSignedExtUrl = `https://cdn.example.com/signed/a.png?token=${"x".repeat(600)}`;
    expect(isSafeExternalAssetUrl(longSignedExtUrl)).toBe(true);

    const docWithLongExtUrl = structuredClone(doc);
    docWithLongExtUrl.assets["long-ext"] = {
      resourceId: "long-ext",
      mimeType: "image/png",
      width: 10,
      height: 10,
      sha256: "b".repeat(64),
      dataBase64: "",
      externalUrl: longSignedExtUrl,
    };
    expect(safeParseMindmapDocument(docWithLongExtUrl).success).toBe(true);
    expect(MindmapDocumentSchema.safeParse(docWithLongExtUrl).success).toBe(true);

    const docWithBadExtUrl = structuredClone(doc);
    docWithBadExtUrl.assets["bad-ext"] = {
      resourceId: "bad-ext",
      mimeType: "image/png",
      width: 10,
      height: 10,
      sha256: "a".repeat(64),
      dataBase64: "",
      externalUrl: "mailto:leak@example.com",
    };
    expect(safeParseMindmapDocument(docWithBadExtUrl).success).toBe(false);
    expect(MindmapDocumentSchema.safeParse(docWithBadExtUrl).success).toBe(false);
  });

  it("merges concurrent Loro deletions and activeSheetId fallback cleanly while evicting stale presences", () => {
    const doc = createDocument([
      createSheet("s1", "Sheet 1", createTopic("r1", "Root 1", {
        children: [createTopic("a", "A"), createTopic("b", "B")],
      })),
      createSheet("s2", "Sheet 2", createTopic("r2", "Root 2")),
    ]);

    const peerA = new LoroSyncAdapter(doc, 1n);
    const peerB = LoroSyncAdapter.fromSnapshot(peerA.exportSnapshot(), 2n);

    // 1. Concurrent topic deletions preserve BOTH tombstones in deletedIds
    peerA.applyCommand({ type: "topic/delete", sheetId: "s1", topicIds: ["a"] });
    peerB.applyCommand({ type: "topic/delete", sheetId: "s1", topicIds: ["b"] });

    // 2. Concurrent sheet/remove(s2) and sheet/switch(s2) converges to a valid activeSheetId
    peerA.applyCommand({ type: "sheet/remove", sheetId: "s2" });
    peerB.applyCommand({ type: "sheet/switch", sheetId: "s2" });

    const updA = peerA.exportUpdates();
    const updB = peerB.exportUpdates();
    peerA.importUpdates(updB);
    peerB.importUpdates(updA);

    const docA = peerA.getDocument();
    const docB = peerB.getDocument();
    expect(docA.deletedIds).toEqual(expect.arrayContaining(["a", "b"]));
    expect(docB.deletedIds).toEqual(expect.arrayContaining(["a", "b"]));
    expect(docA.activeSheetId).toBe("s1");
    expect(docB.activeSheetId).toBe("s1");
    expect(validateDocumentInvariants(docA)).toEqual([]);
    expect(validateDocumentInvariants(docB)).toEqual([]);

    // 3. Stale peer presence eviction & explicit removal
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-06-01T00:00:00Z"));
      peerA.setPeerPresence({
        peerId: "p-old",
        name: "Old",
        color: "#000000FF",
        selectedTopicIds: [],
        updatedAt: Date.now(),
      });
      peerA.setPeerPresence({
        peerId: "p-remove",
        name: "Removable",
        color: "#111111FF",
        selectedTopicIds: [],
        updatedAt: Date.now(),
      });
      expect(peerA.getPeerPresences()).toHaveLength(2);
      peerA.removePeerPresence("p-remove");
      expect(peerA.getPeerPresences()).toHaveLength(1);
      vi.advanceTimersByTime(65_000);
      expect(peerA.getPeerPresences()).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("handles offloaded assets in XMind/SVG export, guards OPML/XMind nesting depth & XML entities, fixes Markdown tasks/notes, tree-table non-leaf props, diff marks/sheet metadata, and multi-sheet fidelity", () => {
    // 1. Offloaded asset (empty dataBase64, valid externalUrl)
    const offloadedDoc = createDocument([
      createSheet("s1", "Offloaded", createTopic("root", "Root", {
        image: { resourceId: "img-r2", width: 200, height: 120, pos: "top" },
        children: [createTopic("c1", "Child")],
      })),
      createSheet("s2", "Second Sheet", createTopic("root-2", "Root 2")),
    ]);
    offloadedDoc.assets["img-r2"] = {
      resourceId: "img-r2",
      mimeType: "image/png",
      width: 200,
      height: 120,
      sha256: "b".repeat(64),
      dataBase64: "",
      externalUrl: "/api/mindmaps/m1/assets/img-r2",
    };
    const xmindBytes = exportToXMind(offloadedDoc);
    const reimported = importFromXMind(xmindBytes);
    expect(reimported.sheets).toHaveLength(2);

    const svgWithExt = serializeToSvg(offloadedDoc, { embedImages: true });
    expect(svgWithExt).toContain('href="/api/mindmaps/m1/assets/img-r2"');
    expect(svgWithExt).not.toContain('href="data:image/png;base64,"');

    // 2. Multi-sheet fidelity warnings on pptx, markdown, opml
    for (const fmt of ["pptx", "markdown", "opml"] as const) {
      const report = getExportFidelityReport(offloadedDoc, fmt, "en");
      expect(report.items.some((it) => it.feature === "Multiple sheets" && it.level === "omitted")).toBe(true);
    }

    // 3. OPML nesting depth guard (no RangeError stack overflow)
    const deepOpml = `<opml version="2.0"><body>${"<outline text=\"a\">".repeat(120)}${"</outline>".repeat(120)}</body></opml>`;
    expect(() => importFromOpml(deepOpml)).toThrow(/depth/i);

    // 4. Legacy XMind XML invalid numeric entity guard (no RangeError)
    const badEntityXml = `<?xml version="1.0"?><xmap-content><sheet id="s1"><topic id="r1"><title>Hi &#99999999;</title></topic></sheet></xmap-content>`;
    const legacyXmind = importFromXMind(zipSync({ "content.xml": strToU8(badEntityXml) }));
    expect(legacyXmind.sheets[0].rootTopic.title.content[0].content?.[0].text).toContain("\uFFFD");

    // 5. Markdown round-trip preserves in_progress/blocked tasks and multi-paragraph `>` notes
    const mdDoc = createDocument([
      createSheet("s-md", "Tasks", createTopic("r", "Tasks", {
        children: [
          createTopic("b1", "Workstream", {
            note: { format: "markdown", text: "Para 1\n\nPara 2" },
            children: [
              createTopic("t1", "Doing item", { task: { status: "in_progress" } }),
              createTopic("t2", "Blocked item", { task: { status: "blocked" } }),
            ],
          }),
        ],
      })),
    ]);
    const mdText = exportToMarkdown(mdDoc);
    const mdParsed = importFromMarkdown(mdText);
    const b1 = mdParsed.sheets[0].rootTopic.children[0];
    expect(b1.note?.text).toBe("Para 1\n\nPara 2");
    expect(b1.children[0].task?.status).toBe("in_progress");
    expect(b1.children[1].task?.status).toBe("blocked");

    // 6. Tree-table preserves non-leaf properties on leaf rows
    const ttDoc = createDocument([
      createSheet("s-tt", "Table", createTopic("r", "Root", {
        children: [
          createTopic("grp", "Group", {
            properties: [{ key: "Owner", value: "Platform" }],
            children: [
              createTopic("leaf1", "Leaf 1", { properties: [{ key: "Status", value: "OK" }] }),
            ],
          }),
        ],
      }), { structure: "treeTable" }),
    ]);
    const ttLayout = new LayoutEngine().compute(ttDoc);
    expect(ttLayout.tableCells?.find((c) => c.topicId === "leaf1" && c.propertyKey === "Owner")?.value).toBe("Platform");
    expect(ttLayout.tableCells?.find((c) => c.topicId === "leaf1" && c.propertyKey === "Status")?.value).toBe("OK");

    // 7. diffMindmapDocuments detects rich-text mark edits, pitchPlan, and structure changes
    const beforeDoc = createDocument([createSheet("s1", "Map", createTopic("r", "Hello"))]);
    const afterDoc = structuredClone(beforeDoc);
    afterDoc.sheets[0].rootTopic.title = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Hello", marks: [{ type: "bold" }] }] }],
    };
    afterDoc.sheets[0].structure = "logic";
    afterDoc.sheets[0].pitchPlan = { slides: [{ id: "sl-1", topicId: "r" }] };
    const diff = diffMindmapDocuments(beforeDoc, afterDoc);
    expect(diff.modified.some((m) => m.topicId === "r" && m.changedFields?.includes("title"))).toBe(true);
    expect(diff.sheetChanges?.some((c) => c.kind === "structure" && c.change === "modified")).toBe(true);
    expect(diff.sheetChanges?.some((c) => c.kind === "pitchPlan" && c.change === "added")).toBe(true);

    // 8. LocalImmerSyncAdapter large transaction preserves LIFO undo order cleanly
    const immerAdapter = new LocalImmerSyncAdapter(createDocument([createSheet("s1", "Tx", createTopic("r", "Root"))]));
    immerAdapter.runTransaction(() => {
      for (let i = 0; i < 30; i++) {
        immerAdapter.applyCommand({
          type: "topic/addChild",
          sheetId: "s1",
          parentId: "r",
          newId: `n-${i}`,
          title: createRichText(`Node ${i}`),
        });
      }
    });
    expect(immerAdapter.getDocument().sheets[0].rootTopic.children).toHaveLength(30);
    immerAdapter.undo();
    expect(immerAdapter.getDocument().sheets[0].rootTopic.children).toHaveLength(0);
  });

  it("distinguishes inline embedded images from external-URL-only images in PNG/SVG/PDF fidelity reports", () => {
    const doc = createDocument([
      createSheet("s1", "Images", createTopic("r", "Root", {
        children: [
          createTopic("t-inline", "Inline", { image: { resourceId: "img-inline", width: 100, height: 80, pos: "top" } }),
          createTopic("t-ext", "External", { image: { resourceId: "img-ext", width: 100, height: 80, pos: "top" } }),
        ],
      })),
    ]);
    doc.assets["img-inline"] = {
      resourceId: "img-inline",
      mimeType: "image/png",
      width: 100,
      height: 80,
      sha256: "a".repeat(64),
      dataBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    };
    doc.assets["img-ext"] = {
      resourceId: "img-ext",
      mimeType: "image/png",
      width: 100,
      height: 80,
      sha256: "b".repeat(64),
      dataBase64: "",
      externalUrl: "https://cdn.example.com/photo.png",
    };

    for (const fmt of ["png", "svg", "pdf"] as const) {
      const report = getExportFidelityReport(doc, fmt, "en");
      expect(report.lossless).toBe(false);
      expect(report.items).toContainEqual(expect.objectContaining({ feature: "Inline images", level: "full", count: 1 }));
      expect(report.items).toContainEqual(expect.objectContaining({ feature: "External-URL images", level: "degraded", count: 1 }));
    }

    // Inline-only document remains lossless for PNG/SVG/PDF
    const inlineOnly = structuredClone(doc);
    delete inlineOnly.sheets[0].rootTopic.children[1].image;
    expect(getExportFidelityReport(inlineOnly, "png", "en").lossless).toBe(true);
  });

  it("validates IDs in doc/replaceSheetRoot and summary/upsert updates, and cascades cleanup/GC on replaced summary subtrees", () => {
    const base = createDocument([
      createSheet(
        "s1",
        "Map",
        createTopic("root", "Root", {
          children: [createTopic("c1", "Child 1"), createTopic("c2", "Child 2")],
        }),
        {
          floatingTopics: [createTopic("f1", "Floating", { floatingPos: { x: 40, y: 40 } })],
        },
      ),
    ]);

    // Delete c2 so "c2" enters doc.deletedIds
    const afterDel = applyMindmapCommand(base, { type: "topic/delete", sheetId: "s1", topicIds: ["c2"] }).nextDoc;
    expect(afterDel.deletedIds).toContain("c2");

    // 1. doc/replaceSheetRoot rejects invalid ID format, internal duplicates, floating collision, and deletedIds reuse
    expect(
      applyMindmapCommand(afterDel, {
        type: "doc/replaceSheetRoot",
        sheetId: "s1",
        rootTopic: createTopic("bad id!", "Bad"),
      }).rejected?.code,
    ).toBe("INVALID_COMMAND");

    expect(
      applyMindmapCommand(afterDel, {
        type: "doc/replaceSheetRoot",
        sheetId: "s1",
        rootTopic: createTopic("root", "Root", {
          children: [createTopic("dup", "A"), createTopic("dup", "B")],
        }),
      }).rejected?.code,
    ).toBe("INVALID_COMMAND");

    expect(
      applyMindmapCommand(afterDel, {
        type: "doc/replaceSheetRoot",
        sheetId: "s1",
        rootTopic: createTopic("root", "Root", {
          children: [createTopic("f1", "Collides with floating")],
        }),
      }).rejected?.code,
    ).toBe("INVALID_COMMAND");

    expect(
      applyMindmapCommand(afterDel, {
        type: "doc/replaceSheetRoot",
        sheetId: "s1",
        rootTopic: createTopic("root", "Root", {
          children: [createTopic("c2", "Reuses deleted tombstone")],
        }),
      }).rejected?.code,
    ).toBe("INVALID_COMMAND");

    // Preserving existing root/child IDs in doc/replaceSheetRoot succeeds cleanly
    const validReplace = applyMindmapCommand(afterDel, {
      type: "doc/replaceSheetRoot",
      sheetId: "s1",
      rootTopic: createTopic("root", "Updated Root", {
        children: [createTopic("c1", "Kept Child 1"), createTopic("c3", "Fresh Child 3")],
      }),
    });
    expect(validReplace.rejected).toBeUndefined();
    expect(validateDocumentInvariants(validReplace.nextDoc)).toEqual([]);

    // 2. summary/upsert update branch validates new IDs and runs cascadeCleanup + gcUnreferencedAssets
    const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const sumAsset = {
      resourceId: "img-sum-only",
      mimeType: "image/png" as const,
      width: 16,
      height: 16,
      sha256: "f".repeat(64),
      dataBase64: pngBase64,
    };
    let cur = applyMindmapCommand(validReplace.nextDoc, {
      type: "summary/upsert",
      sheetId: "s1",
      summary: {
        id: "sum-1",
        parentId: "root",
        startIndex: 0,
        endIndex: 1,
        brace: "curly",
        topic: createTopic("sum-t-old", "Old Summary", {
          callout: { id: "sum-co-old", title: createRichText("Note") },
        }),
      },
    }).nextDoc;
    cur = applyMindmapCommand(cur, {
      type: "topic/setImage",
      sheetId: "s1",
      topicId: "sum-t-old",
      image: { resourceId: "img-sum-only", width: 16, height: 16, pos: "top" },
      asset: sumAsset,
    }).nextDoc;
    cur = applyMindmapCommand(cur, {
      type: "relationship/upsert",
      sheetId: "s1",
      relationship: { id: "rel-to-sum", fromId: "c1", toId: "sum-t-old" },
    }).nextDoc;
    expect(cur.assets["img-sum-only"]).toBeDefined();
    expect(cur.sheets[0].relationships).toHaveLength(1);

    // Reject summary update whose new subtree collides with an existing ID or deleted tombstone
    expect(
      applyMindmapCommand(cur, {
        type: "summary/upsert",
        sheetId: "s1",
        summary: {
          id: "sum-1",
          parentId: "root",
          startIndex: 0,
          endIndex: 1,
          brace: "curly",
          topic: createTopic("c1", "Collides with c1"),
        },
      }).rejected?.code,
    ).toBe("INVALID_COMMAND");

    // Valid summary topic replacement tombstones vanished IDs, drops dangling relationships, and GCs orphaned assets
    const updatedSum = applyMindmapCommand(cur, {
      type: "summary/upsert",
      sheetId: "s1",
      summary: {
        id: "sum-1",
        parentId: "root",
        startIndex: 0,
        endIndex: 1,
        brace: "bracket",
        topic: createTopic("sum-t-new", "New Summary"),
      },
    });
    expect(updatedSum.rejected).toBeUndefined();
    expect(updatedSum.nextDoc.deletedIds).toEqual(expect.arrayContaining(["sum-t-old", "sum-co-old", "rel-to-sum"]));
    expect(updatedSum.nextDoc.sheets[0].relationships).toHaveLength(0);
    expect(updatedSum.nextDoc.assets["img-sum-only"]).toBeUndefined();
    expect(validateDocumentInvariants(updatedSum.nextDoc)).toEqual([]);
  });

  it("round-trips Pitch-only inline assets through XMind, validates cards.items[].imageResourceId in backup, and renders semantic relationships + stickers in SVG", () => {
    const pngBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    const pngBase64 = pngBytes.toString("base64");
    const doc = createDocument([
      createSheet(
        "s1",
        "Pitch & SVG",
        createTopic("root", "Architecture", {
          stickerId: "rocket",
          labels: ["Core", "2026"],
          properties: [{ key: "SLA", value: "99.99%" }],
          equation: { latex: "E = mc^2" },
          children: [createTopic("b1", "Compute"), createTopic("b2", "Storage")],
        }),
        {
          relationships: [
            { id: "rel-sem-only", fromId: "b1", toId: "b2", semanticKind: "blocks" },
            { id: "rel-sem-titled", fromId: "b2", toId: "b1", semanticKind: "supports", title: "cache" },
          ],
        },
      ),
    ]);
    const compiledDeck = compileSmartPitchDeck(doc, { locale: "en" });
    compiledDeck.slides[0].blocks.push(
      {
        kind: "visual-media",
        id: "vm-hero",
        mediaKind: "image",
        resourceId: "pitch-hero-img",
        caption: { text: "Hero", epistemic: "source", sourceRefs: [{ topicId: "root" }] },
      },
      {
        kind: "cards",
        id: "cards-hero",
        items: [
          {
            id: "card-1",
            title: "Card A",
            body: { text: "Body A", epistemic: "source", sourceRefs: [{ topicId: "b1" }] },
            imageResourceId: "pitch-card-img",
          },
        ],
      },
    );
    doc.sheets[0].pitchDeck = compiledDeck;
    doc.assets["pitch-hero-img"] = {
      resourceId: "pitch-hero-img",
      mimeType: "image/png",
      width: 64,
      height: 48,
      sha256: "1".repeat(64),
      dataBase64: pngBase64,
    };
    doc.assets["pitch-card-img"] = {
      resourceId: "pitch-card-img",
      mimeType: "image/png",
      width: 48,
      height: 48,
      sha256: "2".repeat(64),
      dataBase64: pngBase64,
    };
    expect(MindmapDocumentSchema.safeParse(doc).success).toBe(true);

    // XMind export + import preserves Pitch-only inline assets losslessly
    const xmindBytes = exportToXMind(doc);
    const roundTripped = importFromXMind(xmindBytes);
    expect(roundTripped.assets["pitch-hero-img"]?.dataBase64).toBe(pngBase64);
    expect(roundTripped.assets["pitch-card-img"]?.dataBase64).toBe(pngBase64);

    // SVG serializer renders untitled semanticKind badge, prefixed semanticKind · title badge, and sticker emoji
    const svg = serializeToSvg(doc);
    expect(svg).toContain(">blocks</text>");
    expect(svg).toContain(">supports · cache</text>");
    expect(svg).toContain('data-badge="sticker"');
    expect(svg).toContain("🚀");

    // Fishbone + hybrid subtree placement parity & incremental layout with edgeLabels
    const hybridDoc = createDocument([
      createSheet(
        "s-fish",
        "Fishbone",
        createTopic("f-root", "Effect", {
          children: [
            createTopic("rib-1", "People", {
              edgeLabel: "factor",
              children: [
                createTopic("sub-1", "Training", {
                  edgeLabel: "cause",
                  children: [createTopic("leaf-1", "Onboarding")],
                }),
              ],
            }),
            createTopic("rib-2", "Process", {
              children: [createTopic("sub-2", "Review")],
            }),
          ],
        }),
        { structure: "fishbone" },
      ),
    ]);
    const engine = new LayoutEngine();
    const layout1 = engine.compute(hybridDoc, "s-fish");
    expect(layout1.nodes.size).toBe(6);
    const styledHybrid = applyMindmapCommand(hybridDoc, {
      type: "topic/setStyle",
      sheetId: "s-fish",
      topicIds: ["leaf-1"],
      style: { fillColor: "#DBEAFEFF" },
    });
    const incHybrid = engine.compute(styledHybrid.nextDoc, "s-fish", { dirtyTopicIds: styledHybrid.dirtyTopicIds });
    const freshHybrid = new LayoutEngine().compute(styledHybrid.nextDoc, "s-fish");
    expect(incHybrid.nodes.get("leaf-1")).toEqual(freshHybrid.nodes.get("leaf-1"));
    expect(incHybrid.edges).toBe(layout1.edges);
  });

  it("preserves rich-text inline marks in updateRichTextPlainText and emits dirtyTopicIds on LocalImmerSyncAdapter undo/redo", () => {
    const uniformBold = {
      type: "doc" as const,
      content: [
        {
          type: "paragraph" as const,
          content: [
            {
              type: "text" as const,
              text: "Launch Plan",
              marks: [{ type: "bold" as const }, { type: "textStyle" as const, attrs: { color: "#EF4444FF" } }],
            },
          ],
        },
      ],
    };
    // Unchanged plain text returns exact same object reference
    expect(updateRichTextPlainText(uniformBold, "Launch Plan")).toBe(uniformBold);

    // Uniformly formatted text keeps its marks across edits
    const updatedUniform = updateRichTextPlainText(uniformBold, "Global Launch Plan");
    expect(updatedUniform.content[0].content).toEqual([
      {
        type: "text",
        text: "Global Launch Plan",
        marks: [{ type: "bold" }, { type: "textStyle", attrs: { color: "#EF4444FF" } }],
      },
    ]);

    // Mixed inline runs preserve unchanged prefix and suffix marks
    const mixedRuns = {
      type: "doc" as const,
      content: [
        {
          type: "paragraph" as const,
          content: [
            { type: "text" as const, text: "Phase 1: ", marks: [{ type: "bold" as const }] },
            { type: "text" as const, text: "alpha", marks: [{ type: "code" as const }] },
            { type: "text" as const, text: " release", marks: [{ type: "italic" as const }] },
          ],
        },
      ],
    };
    const updatedMixed = updateRichTextPlainText(mixedRuns, "Phase 1: beta release");
    expect(updatedMixed.content[0].content).toEqual([
      { type: "text", text: "Phase 1: ", marks: [{ type: "bold" }] },
      { type: "text", text: "beta", marks: [{ type: "code" }] },
      { type: "text", text: " release", marks: [{ type: "italic" }] },
    ]);

    // LocalImmerSyncAdapter undo & redo emit non-empty dirtyTopicIds
    const doc = createDocument([
      createSheet("s1", "Sheet", createTopic("root", "Root", { children: [createTopic("n1", "Node 1")] })),
    ]);
    const adapter = new LocalImmerSyncAdapter(doc);
    const seenDirty: string[][] = [];
    adapter.subscribe((_next, dirty) => seenDirty.push([...dirty]));
    adapter.applyCommand({
      type: "topic/setStyle",
      sheetId: "s1",
      topicIds: ["n1"],
      style: { fillColor: "#FEF3C7FF" },
    });
    adapter.undo();
    adapter.redo();
    expect(seenDirty).toEqual([["n1"], ["n1"], ["n1"]]);
  });
});
