import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as core from "@loomind/core";
import { SlideRenderer } from "../src/pitch/SlideRenderer.js";
import { SlideThumbnail, type SlideThumbnailProps } from "../src/pitch/SlideStage.js";

const theme = core.getPresentationTheme("executive-slate");
const slide: core.PitchSlideV2 = {
  slideId: "diagram", archetype: "subtree-spotlight", headline: "Source diagram", headlineEpistemic: "source",
  blocks: [{ kind: "subtree-diagram", id: "subtree", rootTopicId: "branch", maxDepth: 3 }],
  speakerNotes: { talkingPoints: [], caveatsAndSources: [] }, sourceTopicIds: [], sourceHashes: {},
};

function fixture() {
  return core.createDocument([core.createSheet("sheet", "Research", core.createTopic("root", "Research", {
    children: [core.createTopic("branch", "Branch", { collapsed: true, children: [
      core.createTopic("leaf-a", "Original evidence"), core.createTopic("leaf-b", "Second evidence"),
    ] })],
  }))]);
}

function renderSvg(doc: core.MindmapDocument, rootTopicId = "branch", activeTheme = theme): string {
  const html = renderToStaticMarkup(React.createElement(SlideRenderer, {
    doc, slide: { ...slide, blocks: [{ kind: "subtree-diagram", id: "subtree", rootTopicId, maxDepth: 3 }] },
    theme: activeTheme, slideIndex: 0, totalSlides: 1, locale: "en", mode: "present", readOnly: true,
  }));
  const image = html.match(/<img[^>]* src="data:image\/svg\+xml;charset=utf-8,([^"]+)"/);
  expect(image, "the actual renderer emits an SVG image").not.toBeNull();
  return decodeURIComponent(image![1]);
}

function expectFresh(doc: core.MindmapDocument, before: string, rootTopicId = "branch", activeTheme = theme) {
  const actual = renderSvg(doc, rootTopicId, activeTheme);
  const expected = core.renderSubtreeToSvg(doc, rootTopicId, {
    maxDepth: 3, theme: activeTheme, transparentBg: true, padding: 18, externalImages: "omit",
  });
  expect(actual).toBe(expected);
  expect(actual).not.toBe(before);
  return actual;
}

function previewProps(doc: core.MindmapDocument): SlideThumbnailProps {
  return { doc, slide, theme, slideIndex: 0, totalSlides: 1, locale: "en", eager: true };
}
const compareThumbnails = (SlideThumbnail as unknown as {
  compare: (previous: SlideThumbnailProps, next: SlideThumbnailProps) => boolean;
}).compare;

afterEach(() => vi.restoreAllMocks());

describe("Pitch subtree preview freshness", () => {
  it("invalidates an immutable source edit below a folded ancestor", () => {
    const adapter = new core.LocalImmerSyncAdapter(fixture());
    const original = adapter.getDocument();
    const before = renderSvg(original);
    expect(before).toContain("Original evidence");
    adapter.applyCommand({ type: "topic/setTitle", sheetId: "sheet", topicId: "leaf-a", title: core.createRichText("Revised evidence") });
    const next = adapter.getDocument();
    expect(next).not.toBe(original);
    expect(original.sheets[0].rootTopic.children[0].collapsed).toBe(true);
    expect(expectFresh(next, before)).toContain("Revised evidence");
    expect(renderSvg(original)).toBe(before);
  });

  it("updates image bytes when the topic keeps the same asset reference", () => {
    const asset = (color: string): core.InlineAsset => ({
      resourceId: "image", mimeType: "image/svg+xml", width: 24, height: 24, sha256: color.repeat(64).slice(0, 64),
      dataBase64: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="#${color}"/></svg>`).toString("base64"),
    });
    const image = { resourceId: "image", width: 24, height: 24, pos: "left" as const };
    const doc = fixture();
    doc.sheets[0].rootTopic.children[0].image = image;
    doc.assets.image = asset("112233");
    const adapter = new core.LocalImmerSyncAdapter(doc);
    const before = renderSvg(doc);
    expect(before).toContain(doc.assets.image.dataBase64);
    adapter.applyCommand({ type: "topic/setImage", sheetId: "sheet", topicId: "branch", image, asset: asset("445566") });
    const next = adapter.getDocument();
    expect(next.assets).not.toBe(doc.assets);
    expect(expectFresh(next, before)).toContain(next.assets.image.dataBase64);
    expect(compareThumbnails(previewProps(doc), previewProps(next))).toBe(false);
  });

  it("updates relationship-only edits in the SVG and allows the thumbnail to rerender", () => {
    const doc = fixture();
    doc.sheets[0].relationships = [{ id: "edge", fromId: "leaf-a", toId: "leaf-b", title: "Original dependency" }];
    const adapter = new core.LocalImmerSyncAdapter(doc);
    const before = renderSvg(doc);
    adapter.applyCommand({ type: "relationship/upsert", sheetId: "sheet", relationship: {
      ...doc.sheets[0].relationships[0], title: "Revised dependency", style: { strokeColor: "#DD2233FF", strokeWidth: 3 },
    } });
    const next = adapter.getDocument();
    expect(next.sheets[0].rootTopic).toBe(doc.sheets[0].rootTopic);
    expect(expectFresh(next, before)).toContain("Revised dependency");
    expect(compareThumbnails(previewProps(doc), previewProps(next))).toBe(false);
  });

  it("uses the core renderer's summary-topic lookup and notices edits within that source", () => {
    const doc = fixture();
    doc.sheets[0].summaries = [{ id: "summary", parentId: "branch", startIndex: 0, endIndex: 1, brace: "curly", topic:
      core.createTopic("summary-root", "Conclusion", { children: [core.createTopic("summary-leaf", "Original summary detail")] }),
    }];
    const adapter = new core.LocalImmerSyncAdapter(doc);
    const before = renderSvg(doc, "summary-root");
    expect(before).toContain("Original summary detail");
    adapter.applyCommand({ type: "topic/setTitle", sheetId: "sheet", topicId: "summary-leaf", title: core.createRichText("Revised summary detail") });
    const next = adapter.getDocument();
    expect(next.sheets[0].rootTopic).toBe(doc.sheets[0].rootTopic);
    expect(expectFresh(next, before, "summary-root")).toContain("Revised summary detail");
    expect(compareThumbnails(previewProps(doc), previewProps(next))).toBe(false);
  });

  it.each(["style", "structure"] as const)("invalidates topic %s changes omitted by the old content hash", (change) => {
    const adapter = new core.LocalImmerSyncAdapter(fixture());
    const before = renderSvg(adapter.getDocument());
    adapter.applyCommand(change === "style"
      ? { type: "topic/setStyle", sheetId: "sheet", topicIds: ["leaf-a"], style: { fontSize: 32 } }
      : { type: "topic/setStructure", sheetId: "sheet", topicId: "branch", structure: "org" });
    expectFresh(adapter.getDocument(), before);
  });

  it.each(["bgSurface", "textPrimary", "textOnAccent", "borderStrong"] as const)("updates %s without requiring a new theme ID/accent/canvas", (field) => {
    const doc = fixture();
    const before = renderSvg(doc);
    const nextTheme = { ...theme, [field]: "#E26A37FF" };
    expectFresh(doc, before, "branch", nextTheme);
  });

  it("distinguishes actual sheets when an omitted sheetId uses a different fallback", () => {
    const doc = fixture();
    const before = renderSvg(doc);
    const next = { ...doc, activeSheetId: "missing", sheets: [{ ...doc.sheets[0], id: "other-sheet", relationships: [
      { id: "other-edge", fromId: "leaf-a", toId: "leaf-b", title: "Fallback sheet relationship" },
    ] }] };
    expectFresh(next, before);
    expect(compareThumbnails(previewProps(doc), previewProps(next))).toBe(false);
  });

  it("reuses the SVG after a deck-only edit without retaining the document as a cache key", () => {
    const doc = fixture();
    const adapter = new core.LocalImmerSyncAdapter(doc);
    const spy = vi.spyOn(core, "renderSubtreeToSvg");
    const before = renderSvg(doc);
    adapter.applyCommand({ type: "sheet/setPitchDeck", sheetId: "sheet", pitchDeck: {
      version: 2, deckId: "deck", title: "Edited deck", mode: "offline_smart", theme: { themeId: theme.id }, slides: [slide], generatedAt: "2026-12-12T00:00:00.000Z",
    } });
    const next = adapter.getDocument();
    expect(next.sheets[0]).not.toBe(doc.sheets[0]);
    expect(renderSvg(next)).toBe(before);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("evicts the oldest SVG after 96 distinct previews instead of growing indefinitely", () => {
    const doc = fixture();
    const spy = vi.spyOn(core, "renderSubtreeToSvg");
    const before = renderSvg(doc);
    for (let index = 0; index < 96; index += 1) {
      renderSvg(doc, "branch", { ...theme, bgSurface: `#${index.toString(16).padStart(6, "0")}FF` });
    }
    expect(renderSvg(doc)).toBe(before);
    expect(spy).toHaveBeenCalledTimes(98);
  });
});
