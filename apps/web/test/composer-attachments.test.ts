import { describe, expect, it } from "vitest";
import { richTextToPlainText, validateDocumentInvariants } from "@mindmap/core/model";
import { withAttachments, type SourceAttachment } from "../src/composer-attachments.js";
import { documentFromTopic } from "../src/outline.js";
import { sourcePassages, webpagePassages } from "../src/source-material.js";

describe("composer sources", () => {
  it("keeps citations, source order, template and original document when combining sources", () => {
    const first: SourceAttachment = {
      kind: "source", origin: "text", name: "Meeting notes", title: "Meeting notes", address: "",
      passages: sourcePassages("# Plan\r\nKeep this quote."),
    };
    const second: SourceAttachment = {
      kind: "source", origin: "text", name: "Decisions", title: "Decisions", address: "",
      passages: sourcePassages("决定"),
    };
    const base = documentFromTopic("Review", "blank-organic");
    const combined = withAttachments(base, [first, second], "en");
    const [meeting, notes] = combined.sheets[0].rootTopic.children;
    expect([meeting, notes].map((topic) => richTextToPlainText(topic.title))).toEqual(["Meeting notes", "Decisions"]);
    expect(meeting.children[0].note?.text).toBe("Meeting notes · Lines 1–2\n\n# Plan\nKeep this quote.");
    expect(base.sheets[0].rootTopic.children).toEqual([]);
    expect(combined.theme).toEqual(base.theme);
    expect(validateDocumentInvariants(combined)).toEqual([]);
  });
  it("keeps webpage metadata out of group titles, notes and links when mixing sources", () => {
    const passages = webpagePassages(["A useful finding"]);
    const text: SourceAttachment = {
      kind: "source", origin: "text", name: "Manual notes", title: "Manual notes", address: "",
      passages: sourcePassages("Manual notes"),
    };
    const combined = withAttachments(documentFromTopic("Review", "blank-organic"), [
      { kind: "source", origin: "web", name: "Publisher bulletin", address: "https://publisher.test/article", title: passages[0].title, passages }, text,
    ], "en");
    const [article, notes] = combined.sheets[0].rootTopic.children;
    expect(richTextToPlainText(article.title)).toBe("A useful finding");
    expect(article.children[0].note?.text).toBe("A useful finding");
    expect(notes.children[0].note?.text).toBe("Manual notes · Line 1\n\nManual notes");
    expect(JSON.stringify(combined)).not.toMatch(/Publisher bulletin|publisher\.test|Paragraph 1/);
  });
});
