import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  createDocument,
  createSheet,
  createTopic,
  LocalImmerSyncAdapter,
  SUPPORTED_LOCALES,
  validateDocumentInvariants,
  type InlineAsset,
} from "@loomind/core";
import { LoroSyncAdapter } from "@loomind/core/loro";
import { buildAppendImportedSheetsBatch } from "../src/chrome/import-merge.js";
import { MarkdownNotePreview } from "../src/chrome/MarkdownNotePreview.js";
import { ensureEditorLocale } from "../src/i18n.js";

describe("Phase 2 editor craft: Markdown note preview & sheet append merge", () => {
  it("renders structured Markdown notes safely and strips dangerous link schemes", () => {
    const md = [
      "## Architecture Decision",
      "",
      "- [x] Benchmark incremental layout (`0.59ms` p50)",
      "- [ ] Roll out client-side PDF citations",
      "",
      "| Metric | Target |",
      "| --- | --- |",
      "| Latency | **< 15ms** |",
      "",
      "Read [Official Spec](https://loomind.jeremyxie.com/docs) and ignore [XSS](javascript:alert(1)).",
      "",
      "```ts",
      "const safe = true;",
      "```",
    ].join("\n");

    const html = renderToStaticMarkup(
      React.createElement(MarkdownNotePreview, { markdown: md, emptyLabel: "Empty" }),
    );
    expect(html).toContain("Architecture Decision");
    expect(html).toContain('data-md-task="done"');
    expect(html).toContain('data-md-task="todo"');
    expect(html).toContain("<table");
    expect(html).toContain("Official Spec");
    expect(html).toContain('href="https://loomind.jeremyxie.com/docs"');
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain("const safe = true;");

    const emptyHtml = renderToStaticMarkup(
      React.createElement(MarkdownNotePreview, { markdown: "   ", emptyLabel: "Nothing yet" }),
    );
    expect(emptyHtml).toContain('data-note-preview="empty"');
    expect(emptyHtml).toContain("Nothing yet");
  });

  it("appends imported sheets with collision-free IDs, remapped internal links, asset deduplication, and single-step Undo across Local & Loro adapters", () => {
    const sharedAsset: InlineAsset = {
      resourceId: "asset-1",
      mimeType: "image/png",
      dataBase64: "cGljdHVyZQ==",
      width: 200,
      height: 120,
      sha256: "f".repeat(64),
    };
    const uniqueImportedAsset: InlineAsset = {
      resourceId: "asset-1", // Deliberate ID collision with different content/sha256!
      mimeType: "image/png",
      dataBase64: "bmV3LWltYWdl",
      width: 160,
      height: 100,
      sha256: "e".repeat(64),
    };

    const baseSheet = createSheet(
      "sheet-1",
      "Existing Sheet",
      createTopic("root", "Existing Root", {
        image: { resourceId: "asset-1", width: 200, height: 120, pos: "top" },
        children: [createTopic("c1", "Existing Child")],
      }),
    );
    const currentDoc = createDocument([baseSheet]);
    currentDoc.assets["asset-1"] = sharedAsset;

    // Imported doc reuses exact same IDs ("sheet-1", "root", "c1", "asset-1") + internal topic href + boundary + relationship
    const impChildA = createTopic("c1", "Imported Branch A", {
      image: { resourceId: "asset-1", width: 160, height: 100, pos: "top" },
      href: { kind: "topic", target: "c2", label: "Jump to B" },
    });
    const impChildB = createTopic("c2", "Imported Branch B");
    const importedSheet = createSheet(
      "sheet-1",
      "Imported Roadmap",
      createTopic("root", "Imported Root", { children: [impChildA, impChildB] }),
    );
    importedSheet.boundaries = [{ id: "b1", target: { kind: "subtree", topicId: "c1" }, shape: "rounded" }];
    importedSheet.relationships = [{ id: "r1", fromId: "c1", toId: "c2", title: "blocks" }];
    const importedDoc = createDocument([importedSheet]);
    importedDoc.assets["asset-1"] = uniqueImportedAsset;

    for (const Adapter of [LocalImmerSyncAdapter, LoroSyncAdapter]) {
      const adapter = new Adapter(structuredClone(currentDoc));
      const built = buildAppendImportedSheetsBatch(adapter.getDocument(), importedDoc);
      expect("batch" in built).toBe(true);
      if (!("batch" in built)) continue;

      const rejected = adapter.applyCommand(built.batch);
      expect(rejected).toBeUndefined();

      const after = adapter.getDocument();
      expect(validateDocumentInvariants(after)).toEqual([]);
      expect(after.sheets).toHaveLength(2);
      expect(after.activeSheetId).toBe(after.sheets[1].id);
      expect(after.sheets[1].id).not.toBe("sheet-1");

      const addedSheet = after.sheets[1];
      const remappedA = addedSheet.rootTopic.children[0];
      const remappedB = addedSheet.rootTopic.children[1];
      expect(remappedA.id).not.toBe("c1");
      expect(remappedA.href).toEqual({ kind: "topic", target: remappedB.id, label: "Jump to B" });
      expect(addedSheet.relationships[0].fromId).toBe(remappedA.id);
      expect(addedSheet.relationships[0].toId).toBe(remappedB.id);
      expect(remappedA.image?.resourceId).not.toBe("asset-1");
      expect(after.assets[remappedA.image!.resourceId]?.sha256).toBe("e".repeat(64));

      // Single Undo restores original 1-sheet document cleanly
      adapter.undo();
      expect(adapter.getDocument().sheets).toHaveLength(1);
      expect(adapter.getDocument().sheets[0].id).toBe("sheet-1");
    }
  });

  it("exposes localized Phase 2 strings across all 10 supported editor locales", async () => {
    for (const locale of SUPPORTED_LOCALES) {
      const m = await ensureEditorLocale(locale);
      expect(m.dock.noteTabWrite.length, `${locale}.dock.noteTabWrite`).toBeGreaterThan(0);
      expect(m.dock.noteTabPreview.length, `${locale}.dock.noteTabPreview`).toBeGreaterThan(0);
      expect(m.importModal.appendSheetsBtn(2), `${locale}.importModal.appendSheetsBtn`).toContain("2");
      expect(m.exportModal.pngAutoScaledNotice("1", 3), `${locale}.exportModal.pngAutoScaledNotice`).toContain("1");
    }
  });
});
