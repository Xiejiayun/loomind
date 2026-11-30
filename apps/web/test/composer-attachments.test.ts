import { describe, expect, it, vi } from "vitest";
import { richTextToPlainText, validateDocumentInvariants } from "@mindmap/core/model";
import { readAttachment, withAttachments } from "../src/composer-attachments.js";
import { documentFromTopic } from "../src/outline.js";
import { webpagePassages } from "../src/source-material.js";

describe("composer files", () => {
  it("keeps citations, file order, template and original document when combining sources", async () => {
    const markdown = await readAttachment(new File(["# Plan\r\nKeep this quote."], "Meeting.MD"), "en");
    const text = await readAttachment(new File(["决定"], "notes.txt", { type: "text/plain" }), "zh");
    const base = documentFromTopic("Review", "blank-organic");
    const combined = withAttachments(base, [markdown, text], "en");
    const [meeting, notes] = combined.sheets[0].rootTopic.children;
    expect([meeting, notes].map((topic) => richTextToPlainText(topic.title))).toEqual(["Meeting.MD", "notes.txt"]);
    expect(meeting.children[0].note?.text).toBe("Meeting.MD · Lines 1–2\n\n# Plan\nKeep this quote.");
    expect(base.sheets[0].rootTopic.children).toEqual([]);
    expect(combined.theme).toEqual(base.theme);
    expect(validateDocumentInvariants(combined)).toEqual([]);
  });
  it("keeps webpage metadata out of group titles, notes and links when mixing sources", async () => {
    const passages = webpagePassages(["A useful finding"]);
    const text = await readAttachment(new File(["Manual notes"], "notes.txt"), "en");
    const combined = withAttachments(documentFromTopic("Review", "blank-organic"), [
      { kind: "source", origin: "web", name: "Publisher bulletin", address: "https://publisher.test/article", title: passages[0].title, passages }, text,
    ], "en");
    const [article, notes] = combined.sheets[0].rootTopic.children;
    expect(richTextToPlainText(article.title)).toBe("A useful finding");
    expect(article.children[0].note?.text).toBe("A useful finding");
    expect(notes.children[0].note?.text).toBe("notes.txt · Line 1\n\nManual notes");
    expect(JSON.stringify(combined)).not.toMatch(/Publisher bulletin|publisher\.test|Paragraph 1/);
  });
  it("rejects unsupported, empty and binary inputs rather than attaching a filename", async () => {
    for (const [file, error] of [
      [new File(["x"], "book.docx"), /Unsupported/],
      [new File(["x"], "workbook.XMIND", { type: "application/zip" }), /Use Import in the editor/],
      [new File([" \n"], "empty.txt"), /passage/],
      [new File([new Uint8Array([255])], "binary.txt"), /UTF-8/],
      [new File(["\0"], "nul.md"), /UTF-8/],
    ] as const) await expect(readAttachment(file, "en")).rejects.toThrow(error);
  });
  it("decodes UTF-8 across chunk boundaries and saves all local passages", async () => {
    const quotes = ["a".repeat(262_143) + "😀𠮷中文", ...Array.from({ length: 100 }, (_, i) => `- Section ${i + 1}`)];
    const source = await readAttachment(new File([quotes.join("\n\n")], "complete.txt"), "en");
    expect(source.kind).toBe("source");
    if (source.kind !== "source") throw new Error("Expected text source");
    expect(source.passages.map((passage) => passage.quote)).toEqual(quotes);
    const combined = withAttachments(documentFromTopic("Review", "blank-organic"), [source], "en");
    expect(combined.sheets[0].rootTopic.children).toHaveLength(101);
    expect(combined.sheets[0].rootTopic.children[0].note?.text).toBe(`complete.txt · Line 1\n\n${quotes[0]}`);
    expect(combined.sheets[0].rootTopic.children[100].note?.text).toBe("complete.txt · Line 201\n\n- Section 100");
  });
  it("cancels an in-flight file read and ignores its late bytes", async () => {
    const file = new File(["late text"], "late.txt");
    let release!: (bytes: ArrayBuffer) => void;
    vi.spyOn(file, "arrayBuffer").mockReturnValue(new Promise((resolve) => { release = resolve; }));
    const controller = new AbortController();
    const progress = vi.fn();
    const reading = readAttachment(file, "en", { signal: controller.signal, onProgress: progress });
    controller.abort();
    await expect(reading).rejects.toMatchObject({ name: "AbortError" });
    release(new TextEncoder().encode("late text").buffer);
    await Promise.resolve();
    expect(progress).toHaveBeenCalledTimes(1);
    const untouched = new File(["text"], "untouched.txt");
    const bytes = vi.spyOn(untouched, "arrayBuffer");
    await expect(readAttachment(untouched, "en", { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(bytes).not.toHaveBeenCalled();
  });
});
