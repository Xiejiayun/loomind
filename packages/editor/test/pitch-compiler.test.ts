import { describe, expect, it } from "vitest";
import { createDocument, createSheet, createTopic } from "@loomind/core";
import { compilePitchDeck } from "../src/pitch/compiler.js";

describe("pitch table of contents", () => {
  it.each([0, 1, 6, 7, 13])("paginates %i sections without losing or renumbering branches", (count) => {
    const branches = Array.from({ length: count }, (_, i) => createTopic(`branch-${i}`, `Section ${i + 1}`));
    const doc = createDocument([createSheet("sheet", "Review", createTopic("root", "Review", { children: branches }))]);
    const slides = compilePitchDeck(doc, undefined, "en");
    const contents = slides.filter((slide) => slide.layout === "toc-grid");

    expect(contents).toHaveLength(Math.ceil(count / 6));
    expect(new Set(slides.map((slide) => slide.id)).size).toBe(slides.length);
    expect(contents.flatMap((slide) => slide.bullets.map((bullet) => bullet.id))).toEqual(branches.map((branch) => branch.id));
    expect(contents.flatMap((slide) => slide.bullets.map((_, i) => slide.tocStartIndex! + i + 1)))
      .toEqual(Array.from({ length: count }, (_, i) => i + 1));
    contents.forEach((slide, i) => {
      expect(slide.bullets.length).toBeLessThanOrEqual(6);
      expect(slide.title).toBe(contents.length > 1 ? `Overview (${i + 1}/${contents.length})` : "Overview");
    });
    expect(slides.filter((slide) => slide.layout === "bullet-list").map((slide) => slide.title))
      .toEqual(branches.map((_, i) => `Section ${i + 1}`));
  });

  it("uses the active sheet and keeps content pagination, notes and task status", () => {
    const branch = createTopic("branch", "Details", {
      note: { format: "markdown", text: "Speaker notes" },
      children: Array.from({ length: 7 }, (_, i) => createTopic(`item-${i}`, `Point ${i + 1}`, {
        task: { status: "done" },
      })),
    });
    const doc = createDocument([
      createSheet("other", "Other"),
      createSheet("active", "Current", createTopic("root", "Current", { children: [branch] })),
    ]);
    doc.activeSheetId = "active";
    const slides = compilePitchDeck(doc, undefined, "en");
    expect(slides[0].title).toBe("Current");
    expect(slides.slice(2).map((slide) => [slide.layout, slide.title, slide.bullets.length, slide.note]))
      .toEqual([["split-media", "Details (1/2)", 6, "Speaker notes"], ["bullet-list", "Details (2/2)", 1, "Speaker notes"]]);
    expect(slides.slice(2).flatMap((slide) => slide.bullets.map((bullet) => bullet.taskStatus)))
      .toEqual(Array(7).fill("done"));
    expect(compilePitchDeck(doc, "other", "en")[0].title).toBe("Other");
  });
});
