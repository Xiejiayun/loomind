import { describe, expect, it } from "vitest";
import {
  createDocument,
  createRichText,
  createSheet,
  createTopic,
  LocalImmerSyncAdapter,
  richTextToPlainText,
} from "@loomind/core";
import { createReadOnlyGuardAdapter } from "../src/readonly-adapter.js";

function sampleDoc() {
  const root = createTopic("root", "Root", { children: [createTopic("child", "Child")] });
  return createDocument([
    createSheet("s1", "Sheet 1", root),
    createSheet("s2", "Sheet 2", createTopic("root2", "Second")),
  ]);
}

describe("editor readOnly adapter guard", () => {
  it("blocks content, layout, theme, replaceDocument, and undo/redo while allowing sheet switch and collapse", () => {
    let readOnly = true;
    const inner = new LocalImmerSyncAdapter(sampleDoc());
    const guarded = createReadOnlyGuardAdapter(inner, () => readOnly);

    guarded.applyCommand({ type: "sheet/setLayout", sheetId: "s1", structure: "logic" });
    guarded.applyCommand({ type: "theme/set", patch: { paletteId: "aurora" } });
    guarded.applyCommand({ type: "topic/setTitle", sheetId: "s1", topicId: "root", title: createRichText("Hacked") });
    guarded.replaceDocument(createDocument([createSheet("s3", "Replaced")]));

    const docAfterBlocked = guarded.getDocument();
    expect(docAfterBlocked.sheets[0].structure).toBe("mindmap");
    expect(docAfterBlocked.theme.paletteId).not.toBe("aurora");
    expect(richTextToPlainText(docAfterBlocked.sheets[0].rootTopic.title)).toBe("Root");
    expect(docAfterBlocked.sheets.map((s) => s.id)).toEqual(["s1", "s2"]);

    // View-only navigation still works
    guarded.applyCommand({ type: "topic/toggleCollapse", sheetId: "s1", topicId: "root" });
    expect(guarded.getDocument().sheets[0].rootTopic.collapsed).toBe(true);
    guarded.applyCommand({ type: "sheet/switch", sheetId: "s2" });
    expect(guarded.getDocument().activeSheetId).toBe("s2");

    // Dynamic readOnly toggle to writable restores editing and undo/redo
    readOnly = false;
    guarded.applyCommand({ type: "sheet/switch", sheetId: "s1" });
    guarded.applyCommand({ type: "sheet/setLayout", sheetId: "s1", structure: "logic" });
    expect(guarded.getDocument().sheets[0].structure).toBe("logic");
    expect(guarded.canUndo()).toBe(true);

    // Toggling back to readOnly blocks undo/redo again
    readOnly = true;
    expect(guarded.canUndo()).toBe(false);
    guarded.undo();
    expect(guarded.getDocument().sheets[0].structure).toBe("logic");
  });
});
