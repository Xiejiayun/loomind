import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  compileSmartPitchDeck, createDocument, createSheet, createTopic, exportToMarkdown, exportToOpml, exportToXMind,
  getExportFidelityReport, importFromMarkdown, importFromOpml, importFromXMind, importLoomindBackup,
} from "../src/index.js";

describe("export reports match the serialized artifact", () => {
  it("counts the entire workbook and distinguishes embedded from remote-only XMind images", () => {
    const image = { width: 20, height: 20, pos: "top" as const };
    const doc = createDocument([
      createSheet("first", "First", createTopic("one", "First")),
      createSheet("second", "Second", createTopic("two", "Second", {
        image: { ...image, resourceId: "photo" },
        children: [createTopic("three", "Third", { image: { ...image, resourceId: "remote" } })],
      })),
    ]);
    const dataBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    doc.assets.photo = { resourceId: "photo", width: 20, height: 20, mimeType: "image/png", dataBase64,
      sha256: createHash("sha256").update(Buffer.from(dataBase64, "base64")).digest("hex") };
    doc.assets.remote = { ...doc.assets.photo, resourceId: "remote", dataBase64: "", externalUrl: "https://cdn.example.org/remote.png" };
    expect(importLoomindBackup(JSON.stringify(doc))).toEqual(doc);
    expect(getExportFidelityReport(doc, "json", "en")).toMatchObject({ lossless: true, items: [{ count: 3 }] });
    const restored = importFromXMind(exportToXMind(doc));
    expect(restored.sheets).toHaveLength(2);
    expect(restored.sheets[1].rootTopic.children[0].image).toBeUndefined();
    expect(restored.assets[restored.sheets[1].rootTopic.image!.resourceId].dataBase64).toBe(dataBase64);
    const report = getExportFidelityReport(doc, "xmind", "en");
    expect(report.lossless).toBe(false);
    expect(report.items).toContainEqual(expect.objectContaining({ feature: "External-URL images", level: "omitted", count: 1 }));
    expect(report.items).toContainEqual(expect.objectContaining({ feature: "Inline images", level: "full", count: 1 }));
    expect(getExportFidelityReport(doc, "svg", "en").items).toMatchObject([{ feature: "Multiple sheets", count: 1 }]);
    delete doc.sheets[1].rootTopic.children[0].image;
    expect(getExportFidelityReport(doc, "xmind", "en").lossless).toBe(true);

    // importLoomindBackup rejects missing cards.items[].imageResourceId
    const brokenBackup = structuredClone(doc);
    const validDeck = compileSmartPitchDeck(brokenBackup, { sheetId: "first", locale: "en" });
    validDeck.slides[0].blocks.push({
      kind: "cards",
      id: "cards-1",
      items: [
        {
          id: "card-item-1",
          title: "Card",
          body: { text: "Body", epistemic: "source", sourceRefs: [{ topicId: "one" }] },
          imageResourceId: "missing-card-asset",
        },
      ],
    });
    brokenBackup.sheets[0].pitchDeck = validDeck;
    expect(() => importLoomindBackup(JSON.stringify(brokenBackup))).toThrow(/Missing image: missing-card-asset/);
  });

  it("distinguishes Markdown heading tasks, checklist status and extra task details from OPML", () => {
    const doc = createDocument([createSheet("sheet", "Plan", createTopic("root", "Plan", {
      task: { status: "blocked" },
      children: [createTopic("phase", "Phase", { task: { status: "done" }, children: [
        createTopic("todo", "Start", { task: { status: "todo" } }),
        createTopic("current", "Continue", { task: { status: "in_progress", owner: "Team", priority: 2, progress: 40 },
          note: { format: "markdown", text: "Keep this note" } }),
      ] })],
    }))]);
    const markdown = importFromMarkdown(exportToMarkdown(doc)).sheets[0].rootTopic;
    expect(markdown.task).toBeUndefined();
    expect(markdown.children[0].task).toBeUndefined();
    expect(markdown.children[0].children.map((item) => item.task)).toEqual([{ status: "todo" }, { status: "in_progress" }]);
    expect(markdown.children[0].children[1].note?.text).toBe("Keep this note");
    const report = getExportFidelityReport(doc, "markdown", "en");
    expect(report.lossless).toBe(false);
    expect(report.items).toContainEqual(expect.objectContaining({ feature: "Heading tasks", level: "omitted", count: 2 }));
    expect(report.items).toContainEqual(expect.objectContaining({ feature: "Task details", level: "degraded", count: 1 }));
    const opml = importFromOpml(exportToOpml(doc)).sheets[0].rootTopic;
    expect(opml.task?.status).toBe("blocked");
    expect(opml.children[0].task?.status).toBe("done");
    expect(opml.children[0].children[1].task).toEqual(doc.sheets[0].rootTopic.children[0].children[1].task);
    expect(getExportFidelityReport(doc, "opml", "en").lossless).toBe(true);
  });

  it.each(["opml", "markdown"] as const)("counts only exported outline nodes for %s and reports lost evidence", (format) => {
    const sheet = createSheet("sheet", "Plan", createTopic("root", "Plan", {
      provenance: { origin: "source", citations: [{ id: "p1", sourceName: "Notes", sourceKind: "text", quote: "Original" }] },
      children: [createTopic("child", "First")],
    }));
    sheet.floatingTopics.push(createTopic("float", "Not attached", { floatingPos: { x: 40, y: 10 }, children: [createTopic("sub", "Not exported")] }));
    sheet.summaries.push({ id: "summary", parentId: "root", startIndex: 0, endIndex: 0, brace: "curly", topic: createTopic("conclusion", "Summary") });
    const doc = createDocument([sheet]);
    const output = format === "opml" ? exportToOpml(doc) : exportToMarkdown(doc);
    expect(output).toContain("First");
    expect(output).not.toMatch(/Not attached|Not exported|Summary|Original/);
    const report = getExportFidelityReport(doc, format, "en");
    expect(report.lossless).toBe(false);
    expect(report.items).toContainEqual(expect.objectContaining({ feature: "Outline topics", level: "full", count: 2 }));
    expect(report.items).toContainEqual(expect.objectContaining({ feature: "Floating and summary topics", level: "omitted", count: 3 }));
    expect(report.items).toContainEqual(expect.objectContaining({ feature: "Source citations", level: "omitted", count: 1 }));
  });
});
