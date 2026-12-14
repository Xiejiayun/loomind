import { inflateRawSync } from "node:zlib";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/** Minimal ZIP reader using Node's built-in zlib so tests need zero extra dependencies. */
function unzipPptx(bytes: Uint8Array): Record<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder("utf-8");
  const out: Record<string, string> = {};

  // Locate End of Central Directory record (0x06054b50)
  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error("Invalid ZIP: EOCD not found");

  const cdEntries = view.getUint16(eocdOffset + 10, true);
  let cdOffset = view.getUint32(eocdOffset + 16, true);

  for (let e = 0; e < cdEntries; e++) {
    if (view.getUint32(cdOffset, true) !== 0x02014b50) break;
    const method = view.getUint16(cdOffset + 10, true);
    const compSize = view.getUint32(cdOffset + 20, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    const extraLen = view.getUint16(cdOffset + 30, true);
    const commentLen = view.getUint16(cdOffset + 32, true);
    const localHeaderOffset = view.getUint32(cdOffset + 42, true);
    const name = decoder.decode(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
    cdOffset += 46 + nameLen + extraLen + commentLen;

    const lNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
    const raw = bytes.subarray(dataStart, dataStart + compSize);

    if (name.endsWith(".xml") || name.endsWith(".rels")) {
      const content = method === 8 ? inflateRawSync(raw) : raw;
      out[name] = decoder.decode(content);
    } else if (name.startsWith("ppt/media/")) {
      out[name] = `[binary:${compSize}]`;
    }
  }
  return out;
}

/** Preserve explicit paragraphs and author blank lines when checking native line plans. */
function nativeTextLines(xml: string): string[] {
  const entities: Record<string, string> = {
    "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'",
  };
  const decode = (text: string) => text.replace(/&(?:amp|lt|gt|quot|apos);/g, entity => entities[entity]!);
  return [...xml.matchAll(/<a:p>(.*?)<\/a:p>/gs)].map(paragraph =>
    [...paragraph[1].matchAll(/<a:t>(.*?)<\/a:t>/gs)].map(run => decode(run[1])).join(""));
}
import {
  createDocument,
  createSheet,
  createTopic,
  computeSlideLayout,
  fitPitchFooterText,
  getPresentationTheme,
  PITCH_THEME_LIST,
  PitchDeckV2Schema,
  SUPPORTED_LOCALES,
  type MindmapDocument,
  type PitchDeckV2,
  type PitchSlideV2,
  type ComputedPitchTextBox,
} from "@loomind/core";
import {
  getEditorMessages,
  ensureEditorLocale,
} from "../src/i18n.js";
import {
  convertSlideArchetype,
  getCompatibleArchetypes,
  resolveActivePitchDeck,
} from "../src/pitch/compiler.js";
import { PitchChart } from "../src/pitch/PitchChart.js";
import { exportPitchToPptx, exportPitchV2ToPptx, resolveAssetToDataUrlDetailed, type PptxImageDeliveryReport } from "../src/pitch/pptx-export.js";
import {
  applyGapResearchResultToGrounded,
  mergeGapResearchSpeakerCaveats,
  SlideRenderer,
} from "../src/pitch/SlideRenderer.js";
import { SlideThumbnail } from "../src/pitch/SlideStage.js";
import { denseSlotName, denseSurfaceHex, denseWarningInk } from "../src/pitch/dense-content.js";
import {
  buildChatSourcePassages,
  collectMapPitchContext,
  resolveReusableSourcePassages,
} from "../src/chrome/ai-intent-helpers.js";

function buildRichTestDoc(): MindmapDocument {
  const root = createTopic("root", "Q3 架构演进与决策汇报", {
    subtitle: "聚焦核心增长、风险治理与三阶段路线图",
    note: {
      format: "markdown",
      text: "会议背景：本次评审需确认数据库迁移方案与关键阻塞解阻计划。",
    },
    children: [
      createTopic("branch-compare", "存储方案对比", {
        children: [
          createTopic("opt-a", "D1 边缘方案", {
            properties: [
              { key: "延迟", value: "12ms", kind: "text" },
              { key: "月成本", value: "$45", kind: "number" },
            ],
          }),
          createTopic("opt-b", "RDS 中心集群", {
            properties: [
              { key: "延迟", value: "68ms", kind: "text" },
              { key: "月成本", value: "$420", kind: "number" },
            ],
          }),
        ],
      }),
      createTopic("branch-roadmap", "Q3 推进路线图", {
        structure: "timeline",
        children: [
          createTopic("m1", "Phase 1 基线压测", {
            task: { status: "done", dueDate: "2026-07-15", owner: "Alice" },
          }),
          createTopic("m2", "Phase 2 灰度切流", {
            task: { status: "in_progress", dueDate: "2026-08-10", owner: "Bob" },
          }),
          createTopic("m3", "Phase 3 全量发布", {
            task: { status: "todo", dueDate: "2026-09-01", owner: "Carol" },
          }),
        ],
      }),
      createTopic("branch-risk", "关键风险与阻塞项", {
        children: [
          createTopic("r1", "安全合规审计", {
            task: { status: "blocked", priority: 1, owner: "SecOps" },
            note: {
              format: "markdown",
              text: "Pilot minutes · Lines 1–2 · https://source.example.test/meetings/42#decision\n\nThe team kept the Friday date after the vendor call.",
            },
          }),
          createTopic("r2", "冷启动超时缓解", {
            task: { status: "in_progress", priority: 2, owner: "Infra" },
          }),
        ],
      }),
      createTopic("branch-deep", "系统模块拆解", {
        children: [
          createTopic("d1", "数据层", {
            children: [
              createTopic("d1a", "WAL 日志"),
              createTopic("d1b", "快照恢复"),
            ],
          }),
          createTopic("d2", "计算层", {
            children: [
              createTopic("d2a", "流式编排"),
              createTopic("d2b", "并发隔离"),
            ],
          }),
          createTopic("d3", "观测层", {
            children: [createTopic("d3a", "链路追踪")],
          }),
        ],
      }),
    ],
  });

  const sheet = createSheet("sheet-main", "Q3 架构汇报", root);
  const doc = createDocument([sheet]);
  doc.assets["asset-ext"] = {
    resourceId: "asset-ext",
    mimeType: "image/png",
    dataBase64: "",
    externalUrl: "https://invalid.example.test/missing-offline.png",
    sha256: "0".repeat(64),
    width: 800,
    height: 600,
  };
  return doc;
}

describe("Pitch v2 resolution, archetype switching, rendering, and native PPTX export", () => {
  it("exports dense list/card text and long headers in the exact shared boxes without autofit", async () => {
    const doc = buildRichTestDoc();
    const deck = resolveActivePitchDeck(doc, { locale: "en" });
    const theme = getPresentationTheme("editorial-porcelain");
    const source: PitchSlideV2 = {
      slideId: "dense-list", archetype: "structured-list", headlineEpistemic: "synthesis",
      eyebrow: "Delivery review", headline: "Retain the complete observation and explain the evidence needed before the delivery decision can be accepted",
      subheadline: "Keep the source material available while discussing the next delivery milestone.",
      blocks: [{ kind: "bullets", id: "dense-list-block", items: Array.from({ length: 6 }, (_, index) => ({
        lead: `Point ${index + 1} needs an owner and complete source evidence`, badge: "Ready for review", status: "in_progress",
        detail: { text: `Original ${index + 1}: ` + "Preserve the complete statement and its uncertainty while keeping the presentation readable. ".repeat(4), epistemic: "synthesis", sourceRefs: [] },
      })) }],
      speakerNotes: { talkingPoints: ["Authored note remains."], caveatsAndSources: [] }, sourceTopicIds: [], sourceHashes: {},
    };
    const card: PitchSlideV2 = { ...structuredClone(source), slideId: "dense-card", archetype: "bento-grid", blocks: [{
      kind: "cards", id: "dense-cards", items: Array.from({ length: 4 }, (_, index) => ({
        id: `source-card-${index}`, title: `Card ${index + 1}: record the original observation before deciding`, badge: "Research",
        body: { text: "正文保留完整来源、关键限定条件与下一步执行说明。".repeat(15), epistemic: "synthesis", sourceRefs: [] },
      })),
    }] };
    deck.slides = [source, card];
    const original = JSON.stringify(deck);
    const layouts = deck.slides.map(item => computeSlideLayout(item, theme));
    const bytes = await exportPitchV2ToPptx(doc, deck, "dense.pptx", { locale: "en", themeId: theme.id, outputMode: "uint8array" });
    const archive = unzipPptx(bytes as Uint8Array);
    const shape = (xml: string, name: string) => {
      const found = xml.match(/<p:sp>.*?<\/p:sp>/gs)?.find(value => value.includes(`name="${name}"`));
      expect(found, name).toBeDefined();
      return found!;
    };
    const assertSlot = (xml: string, name: string, slot: ComputedPitchTextBox) => {
      const target = shape(xml, name);
      expect(target).toContain(`<a:off x="${Math.round(slot.rect.xIn * 914400)}" y="${Math.round(slot.rect.yIn * 914400)}"`);
      expect(target).toContain(`<a:ext cx="${Math.round(slot.rect.wIn * 914400)}" cy="${Math.round(slot.rect.hIn * 914400)}"`);
      expect(target).toContain(`sz="${slot.fontPt * 100}"`);
      expect(target).toContain(`<a:spcPts val="${Math.round(slot.lineHeightPx * 72 / 120 * 100)}"`);
      expect(nativeTextLines(target)).toEqual(slot.lines);
      expect(target).toContain('wrap="none"');
      expect(target).not.toContain("normAutofit");
    };
    for (const [index, layout] of layouts.entries()) {
      const xml = archive[`ppt/slides/slide${index + 1}.xml`];
      const raw = deck.slides[index];
      for (const field of ["eyebrow", "headline", "subheadline"] as const) {
        const slot = layout.headerLayout[field];
        if (slot) assertSlot(xml, denseSlotName(raw.slideId, "header", field), slot);
      }
      const body = layout.blockRects[0].contentLayout!;
      const html = renderToStaticMarkup(React.createElement(SlideRenderer, { doc, slide: raw, theme, slideIndex: index,
        totalSlides: 2, locale: "en", mode: "studio", onPatchSlide: () => {} }));
      if (body.kind === "bullets") for (const item of body.items) {
        assertSlot(xml, denseSlotName(0, item.sourceIndex, "lead"), item.lead);
        assertSlot(xml, denseSlotName(0, item.sourceIndex, "detail"), item.detail!);
        expect(item.detail!.fontPt).toBeGreaterThanOrEqual(15);
      }
      if (body.kind === "cards") for (const item of body.items) {
        assertSlot(xml, denseSlotName(0, item.sourceIndex, "title"), item.title);
        assertSlot(xml, denseSlotName(0, item.sourceIndex, "body"), item.body!);
        expect(html).toContain(`data-pitch-card-id="${item.cardId}"`);
      }
      if (body.kind === "cards") {
        expect(html).toContain('aria-label="Move card left"');
        expect(html).toContain('aria-label="Move card right"');
      }
      expect(html).toContain('data-pitch-excerpt-cue="true"');
      expect(xml).toContain(layout.notesTruncated ? "Excerpt · notes limit reached" : "Excerpt · see notes");
      expect(archive[`ppt/notesSlides/notesSlide${index + 1}.xml`]).toContain("Authored note remains.");
    }
    expect(JSON.stringify(deck)).toBe(original);
  });

  it("reserves the native right edge for unbroken dense text without changing its shared text, font or shape", async () => {
    const doc = buildRichTestDoc();
    doc.assets["native-edge-image"] = { resourceId: "native-edge-image", mimeType: "image/png",
      dataBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6hd0AAAAASUVORK5CYII=",
      sha256: "1".repeat(64), width: 1, height: 1 };
    const deck = resolveActivePitchDeck(doc, { locale: "en" });
    const theme = getPresentationTheme("editorial-porcelain");
    const source: PitchSlideV2 = { slideId: "native-edge", archetype: "bento-grid", variant: "bento-3col",
      headline: "Six dense cards: preserve the evidence and disclose unresolved conclusions", headlineEpistemic: "synthesis",
      blocks: [{ kind: "cards", id: "native-edge-cards", items: [0, 1].map(index => ({ id: `edge-${index}`,
        title: "Synthetic image and text boundary", badge: `0${index + 1}`, imageResourceId: "native-edge-image",
        body: { text: "WMWMWM".repeat(30), epistemic: "synthesis", sourceRefs: [] },
      })) }], speakerNotes: { talkingPoints: [], caveatsAndSources: [] }, sourceTopicIds: [], sourceHashes: {} };
    deck.slides = [source];
    const original = JSON.stringify(deck);
    const content = computeSlideLayout(source, theme).blockRects[0].contentLayout!;
    if (content.kind !== "cards") throw new Error("Expected cards");
    const html = renderToStaticMarkup(React.createElement(SlideRenderer, { doc, slide: source, theme,
      slideIndex: 0, totalSlides: 1, locale: "en", mode: "present" }));
    const archive = unzipPptx(await exportPitchV2ToPptx(doc, deck, "native-edge.pptx", {
      locale: "en", themeId: theme.id, outputMode: "uint8array",
    }) as Uint8Array);
    const shapes = archive["ppt/slides/slide1.xml"].match(/<p:sp>.*?<\/p:sp>/gs)!;
    for (const card of content.items) {
      const slot = card.body!;
      expect(slot.maxLines).toBeGreaterThan(1);
      expect(slot.text).toMatch(/^W[WM]+…$/u);
      expect(html).toContain(slot.lines.join("\n"));
      const body = shapes.find(shape => shape.includes(`name="pitch:0:${card.sourceIndex}:body"`))!;
      expect(nativeTextLines(body)).toEqual(slot.lines);
      expect(body).toContain('wrap="none"');
      expect(body).toContain(`<a:off x="${Math.round(slot.rect.xIn * 914400)}" y="${Math.round(slot.rect.yIn * 914400)}"`);
      expect(body).toContain(`<a:ext cx="${Math.round(slot.rect.wIn * 914400)}" cy="${Math.round(slot.rect.hIn * 914400)}"`);
      expect(body).toContain(`sz="${slot.fontPt * 100}"`);
      expect(body).toContain(`<a:spcPts val="${Math.round(slot.lineHeightPx * 60)}"`);
      expect(body).toContain('rIns="25400"'); // Keep the 2pt reserve used by the shared line plan.
      for (const edge of ["lIns", "tIns", "bIns"]) expect(body).toContain(`${edge}="0"`);
      expect(body).not.toContain("normAutofit");
    }
    expect(JSON.stringify(deck)).toBe(original);
  });

  it("uses shared chart captions and equation sample notes without changing their raw source", async () => {
    const doc = buildRichTestDoc();
    const deck = resolveActivePitchDeck(doc, { locale: "en" });
    const caption = "This chart is a controlled layout fixture. Confirm actual definitions, collection period and missing values before presentation.";
    const sampleNote = "Synthetic sample only: preserve the original measurement conditions.";
    const chart: PitchSlideV2 = { slideId: "shared-media", archetype: "split-insight-visual", headline: "Synthetic media evidence",
      headlineEpistemic: "synthesis", blocks: [{ kind: "visual-media", id: "repeated-media-id", mediaKind: "chart", chartType: "bar",
        categories: ["Alpha", "Beta"], series: [{ name: "Synthetic", values: [3, 7] }],
        caption: { text: caption, epistemic: "synthesis", sourceRefs: [] } }],
      speakerNotes: { talkingPoints: [], caveatsAndSources: [] }, sourceTopicIds: [], sourceHashes: {} };
    const equation: PitchSlideV2 = { ...structuredClone(chart), blocks: [{ kind: "visual-media", id: "repeated-media-id",
      mediaKind: "equation", latex: "E = mc^2", caption: { text: "A synthetic equation caption with its independent sample note.", epistemic: "synthesis", sourceRefs: [] }, sampleNote }] };
    const maximum: PitchSlideV2 = structuredClone(chart);
    const maximumBlock = maximum.blocks[0];
    if (maximumBlock.kind !== "visual-media") throw new Error("Expected chart");
    maximumBlock.caption!.text = "Long synthetic caption; retain the complete source and its qualifications. ".repeat(10).slice(0, 600);
    deck.slides = [chart, equation, maximum];
    PitchDeckV2Schema.parse(deck);
    const sourceBefore = JSON.stringify(deck);
    const theme = getPresentationTheme("editorial-porcelain");
    const archive = unzipPptx(await exportPitchV2ToPptx(doc, deck, "shared-media.pptx", {
      locale: "en", themeId: theme.id, outputMode: "uint8array",
    }) as Uint8Array);
    for (const [index, raw] of deck.slides.entries()) {
      const layout = computeSlideLayout(raw, theme);
      const block = layout.blockRects[0]; const media = block.mediaLayout!;
      const xml = archive[`ppt/slides/slide${index + 1}.xml`];
      const shapes = xml.match(/<p:sp>.*?<\/p:sp>/gs)!;
      const html = renderToStaticMarkup(React.createElement(SlideRenderer, { doc, slide: raw, theme,
        slideIndex: index, totalSlides: deck.slides.length, locale: "en", mode: "present" }));
      expect(html).toContain('data-pitch-media-card="0"');
      expect(html).toContain('data-pitch-media-slot="0"');
      const card = shapes.find(shape => shape.includes('name="pitch:0:media:card"'))!;
      expect(card).toContain(`<a:ext cx="${Math.round(block.rect.wIn * 914400)}" cy="${Math.round(block.rect.hIn * 914400)}"`);
      for (const [field, slot] of [["caption", media.caption], ["sample-note", media.sampleNote]] as const) {
        if (!slot) continue;
        const name = denseSlotName(0, "media", field);
        const shape = shapes.find(value => value.includes(`name="${name}"`))!;
        expect(shape, name).toBeDefined();
        expect(nativeTextLines(shape)).toEqual(slot.lines);
        expect(shape).toContain('wrap="none"');
        expect(shape).not.toContain("normAutofit");
        expect(shape).toContain(`<a:off x="${Math.round(slot.rect.xIn * 914400)}" y="${Math.round(slot.rect.yIn * 914400)}"`);
        expect(shape).toContain(`<a:ext cx="${Math.round(slot.rect.wIn * 914400)}" cy="${Math.round(slot.rect.hIn * 914400)}"`);
        expect(shape).toContain(`sz="${slot.fontPt * 100}"`);
        expect(html).toContain(`data-pitch-slot="${name}"`);
        expect(html).toContain(slot.lines.join("\n"));
        expect(slot.rect.y).toBeGreaterThanOrEqual(media.mediaRect.y + media.mediaRect.h);
        expect(slot.rect.y + slot.rect.h).toBeLessThanOrEqual(block.rect.y + block.rect.h);
      }
      if (index === 0) {
        expect(media.caption!.excerpted).toBe(false);
        expect(media.caption!.text).toBe(caption);
      } else if (index === 1) expect(media.sampleNote!.text).toBe(sampleNote);
      else {
        expect(media.caption!.excerpted).toBe(true);
        expect(html).toContain('data-pitch-excerpt-cue="true"');
        expect(xml).toContain(layout.notesTruncated ? "Excerpt · notes limit reached" : "Excerpt · see notes");
        expect(archive[`ppt/notesSlides/notesSlide${index + 1}.xml`]).toContain(maximumBlock.caption!.text);
      }
    }
    expect(JSON.stringify(deck)).toBe(sourceBefore);
  });

  it("keeps short hero equations inside their media region with readable caption evidence", async () => {
    const doc = buildRichTestDoc();
    const deck = resolveActivePitchDeck(doc, { locale: "en" });
    const source: PitchSlideV2 = { slideId: "short-hero-equation", archetype: "hero-cover", headline: "Synthetic equation",
      headlineEpistemic: "synthesis", blocks: [{ kind: "visual-media", id: "equation", mediaKind: "equation", latex: "E = mc^2",
        caption: { text: "A short equation caption.", epistemic: "source", sourceRefs: [] } }],
      speakerNotes: { talkingPoints: [], caveatsAndSources: [] }, sourceTopicIds: [], sourceHashes: {} };
    const cited = structuredClone(source); cited.slideId += "-cited";
    const long = structuredClone(source); long.slideId += "-long";
    if (cited.blocks[0].kind !== "visual-media" || long.blocks[0].kind !== "visual-media") throw new Error("Expected media");
    cited.blocks[0].caption!.sourceRefs = [{ topicId: "root", field: "note" }];
    long.blocks[0].caption!.text = "Retain the original equation assumptions and source. ".repeat(10);
    long.blocks[0].caption!.sourceRefs = [{ topicId: "root", field: "note" }];
    deck.slides = [source, cited, long];
    PitchDeckV2Schema.parse(deck);
    const original = JSON.stringify(deck);
    const bounds = (shape: string) => {
      const off = shape.match(/<a:off x="(\d+)" y="(\d+)"/)!;
      const ext = shape.match(/<a:ext cx="(\d+)" cy="(\d+)"/)!;
      return { x: Number(off[1]) / 12700, y: Number(off[2]) / 12700,
        w: Number(ext[1]) / 12700, h: Number(ext[2]) / 12700 };
    };
    const rgb = (hex: string) => [0, 2, 4].map(offset => parseInt(hex.slice(offset, offset + 2), 16));
    const luminance = (channels: number[]) => channels.map(value => value / 255)
      .map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
      .reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0);
    for (const theme of PITCH_THEME_LIST) {
      const archive = unzipPptx(await exportPitchV2ToPptx(doc, deck, "short-hero-equation.pptx", {
        locale: "en", themeId: theme.id, outputMode: "uint8array",
      }) as Uint8Array);
      for (const [index, raw] of deck.slides.entries()) {
        const layout = computeSlideLayout(raw, theme);
        const media = layout.blockRects[0].mediaLayout!;
        const shapes = archive[`ppt/slides/slide${index + 1}.xml`].match(/<p:sp>.*?<\/p:sp>/gs)!;
        const equationIndex = shapes.findIndex(shape => shape.includes('name="pitch:0:media:equation"'));
        expect(equationIndex).toBeGreaterThan(0);
        // Native equation renders formatted math (`E = mc²`) rather than raw `^2` LaTeX,
        // while retaining the exact source LaTeX in speaker notes for editing & provenance.
        expect(nativeTextLines(shapes[equationIndex]).join("")).toBe("E = mc²");
        expect(archive[`ppt/notesSlides/notesSlide${index + 1}.xml`]).toContain("E = mc^2");
        for (const shape of [shapes[equationIndex - 1], shapes[equationIndex]]) {
          const box = bounds(shape), region = media.mediaRect;
          expect(box.x).toBeGreaterThanOrEqual(region.xIn * 72 - .01);
          expect(box.y).toBeGreaterThanOrEqual(region.yIn * 72 - .01);
          expect(box.x + box.w).toBeLessThanOrEqual((region.xIn + region.wIn) * 72 + .01);
          expect(box.y + box.h).toBeLessThanOrEqual((region.yIn + region.hIn) * 72 + .01);
          expect(box.y + box.h).toBeLessThanOrEqual(media.caption!.rect.yIn * 72);
        }
        const background = luminance(rgb(theme.bgHero.slice(1, 7)).map(channel => channel * .92 + 255 * .08));
        for (const name of ["pitch:0:media:caption-evidence", "pitch:0:block:excerpt"]) {
          if (name.endsWith("caption-evidence") ? index === 0 : index !== 2) continue;
          const shape = shapes.find(value => value.includes(`name="${name}"`));
          expect(shape, name).toBeDefined();
          const color = shape!.match(/<a:rPr[^>]*>.*?<a:srgbClr val="([0-9A-Fa-f]{6})"/s)![1];
          const foreground = luminance(rgb(color));
          expect((Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05), `${theme.id} ${name} contrast`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
    expect(JSON.stringify(deck)).toBe(original);
  });

  it("keeps native table grid, row heights, padding and placeholder contrast equal to the shared layout", async () => {
    const doc = buildRichTestDoc();
    const deck = resolveActivePitchDeck(doc, { locale: "en" });
    const theme = getPresentationTheme("editorial-porcelain", "light", "#FFFA00");
    const source: PitchSlideV2 = {
      slideId: "native-dense-table", archetype: "comparison-matrix", headline: "Retain evidence in a readable table", headlineEpistemic: "synthesis",
      blocks: [{ kind: "table", id: "native-table", columns: ["Source label", "Evidence and uncertainty", "Next decision"],
        rows: Array.from({ length: 8 }, (_, index) => ({ highlight: index === 0, cells: Array.from({ length: 3 }, (_, column) => ({
          text: `Row ${index + 1} column ${column + 1}: ` + "Detailed source statement with a precise qualification. ".repeat(5),
          epistemic: "placeholder", sourceRefs: [],
        })) })) }], speakerNotes: { talkingPoints: [], caveatsAndSources: [] }, sourceTopicIds: [], sourceHashes: {},
    };
    deck.slides = [source]; deck.theme.brandAccent = "#FFFA00";
    const layout = computeSlideLayout(source, theme);
    const table = layout.blockRects[0].contentLayout!;
    if (table.kind !== "table") throw new Error("Expected table");
    const archive = unzipPptx(await exportPitchV2ToPptx(doc, deck, "table.pptx", { locale: "en", themeId: theme.id, outputMode: "uint8array" }) as Uint8Array);
    const xml = archive["ppt/slides/slide1.xml"];
    expect(xml).toContain("<a:tbl>");
    expect(xml).toContain('name="pitch:0:table:cells"');
    expect([...xml.matchAll(/<a:tr h="(\d+)"/g)].map(match => Number(match[1]))).toEqual(
      [table.headerRect.hIn, ...table.rows.map(row => row.rect.hIn)].map(height => Math.round(height * 914400)));
    expect([...xml.matchAll(/<a:gridCol w="(\d+)"/g)].map(match => Number(match[1]))).toEqual(table.columns.map(column => Math.round(column.rect.wIn * 914400)));
    const cells = [...xml.matchAll(/<a:tc>.*?<\/a:tc>/gs)].map(match => match[0]);
    const slot = table.rows[0].cells[0].text;
    expect(nativeTextLines(cells[3])).toEqual(slot.lines);
    expect(cells[3]).toContain(`sz="${slot.fontPt * 100}"`);
    expect(cells[3]).toContain(`<a:spcPts val="${Math.round(slot.lineHeightPx * 60)}"`);
    expect(cells[3]).toContain('marL="106680"'); // 14px / 120in * 914400
    expect(cells[3]).toContain('marT="60960"'); // 8px / 120in * 914400
    expect(cells[3]).toContain(denseWarningInk(theme, theme.bgAccentTint).slice(1));
    expect(cells[3]).toContain(denseSurfaceHex(theme, theme.bgAccentTint));
    const textColor = cells[3].match(/<a:rPr[^>]*>.*?<a:srgbClr val="([A-F0-9]+)"/s)![1];
    const fillColor = [...cells[3].slice(cells[3].indexOf("<a:tcPr")).matchAll(/<a:srgbClr val="([A-F0-9]+)"/g)].at(-1)![1];
    const luminance = (hex: string) => {
      const rgb = [0, 2, 4].map(offset => parseInt(hex.slice(offset, offset + 2), 16) / 255)
        .map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
      return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
    };
    const light = luminance(fillColor), dark = luminance(textColor);
    expect((Math.max(light, dark) + 0.05) / (Math.min(light, dark) + 0.05)).toBeGreaterThanOrEqual(4.5);
    expect(cells[0]).toContain("Source label"); // Shared text must not be independently uppercased.
    expect(cells.join("")).not.toContain("normAutofit");
    expect(slot.fontPt).toBeGreaterThanOrEqual(15);
    expect(table.omittedSourceRowIndices.length).toBeGreaterThan(0);
    expect(archive["ppt/notesSlides/notesSlide1.xml"]).toContain("Row 8");
  });

  it("keeps legal ragged table rows aligned with empty, non-editable cells in HTML and native PowerPoint", async () => {
    const doc = buildRichTestDoc();
    const deck = resolveActivePitchDeck(doc, { locale: "en" });
    const source: PitchSlideV2 = { slideId: "ragged", archetype: "comparison-matrix", headline: "Partial source rows", headlineEpistemic: "synthesis",
      blocks: [{ kind: "table", id: "ragged-table", columns: ["Source", "Observation", "Action"], rows: [
        { cells: [{ text: "Only source provided", epistemic: "synthesis", sourceRefs: [] }] },
        { cells: [{ text: "Source B", epistemic: "synthesis", sourceRefs: [] }, { text: "Observed", epistemic: "synthesis", sourceRefs: [] }, { text: "Review", epistemic: "synthesis", sourceRefs: [] }] },
      ] }], speakerNotes: { talkingPoints: [], caveatsAndSources: [] }, sourceTopicIds: [], sourceHashes: {} };
    deck.slides = [source];
    expect(PitchDeckV2Schema.safeParse(deck).success).toBe(true);
    const original = JSON.stringify(deck);
    const onPatchSlide = vi.fn();
    const html = renderToStaticMarkup(React.createElement(SlideRenderer, { doc, slide: source, theme: getPresentationTheme("editorial-porcelain"),
      slideIndex: 0, totalSlides: 1, locale: "en", mode: "studio", onPatchSlide }));
    const cells = [...html.matchAll(/<td[^>]*>.*?<\/td>/gs)].map(match => match[0]);
    expect(cells).toHaveLength(6);
    const table = computeSlideLayout(source, getPresentationTheme("editorial-porcelain")).blockRects[0].contentLayout;
    if (table?.kind !== "table") throw new Error("Expected table");
    const sourceCell = table.rows[0].cells[0].text;
    expect(sourceCell.text).toBe("Only source provided");
    expect(cells[0]).toContain(sourceCell.lines.join("\n"));
    expect(cells[0]).toContain('aria-label="Edit table cell"');
    for (const [index, cell] of cells.slice(1, 3).entries()) {
      expect(cell).toContain(`data-pitch-slot="pitch:0:0:cell-${index + 1}"`);
      expect(cell).not.toContain('aria-label="Edit table cell"');
      expect(cell).not.toContain("data-pitch-evidence");
      expect(cell).not.toContain("—");
    }
    const archive = unzipPptx(await exportPitchV2ToPptx(doc, deck, "ragged.pptx", { locale: "en", themeId: "editorial-porcelain", outputMode: "uint8array" }) as Uint8Array);
    const xml = archive["ppt/slides/slide1.xml"];
    const rows = [...xml.matchAll(/<a:tr .*?<\/a:tr>/gs)].map(match => match[0]);
    expect(rows).toHaveLength(3);
    expect(xml.match(/<a:gridCol /g)).toHaveLength(3);
    for (const row of rows) expect(row.match(/<a:tc>/g)).toHaveLength(3);
    const firstRow = [...rows[1].matchAll(/<a:tc>.*?<\/a:tc>/gs)].map(match => match[0]);
    expect(nativeTextLines(firstRow[0])).toEqual(sourceCell.lines);
    expect(firstRow[1].match(/<a:t>[^<]+<\/a:t>/g)).toBeNull();
    expect(firstRow[2].match(/<a:t>[^<]+<\/a:t>/g)).toBeNull();
    expect(onPatchSlide).not.toHaveBeenCalled();
    expect(JSON.stringify(deck)).toBe(original);
  });

  it("reserves card image geometry for embedded, proxied and failed images and records failure sources", async () => {
    const doc = buildRichTestDoc();
    const deck = resolveActivePitchDeck(doc, { locale: "en" });
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6hd0AAAAASUVORK5CYII=";
    const source: PitchSlideV2 = { slideId: "image-card", archetype: "bento-grid", headline: "Image delivery", headlineEpistemic: "synthesis",
      blocks: [{ kind: "cards", id: "image-cards", items: [{ id: "stable-card", title: "Keep the image slot stable", imageResourceId: "card-asset",
        body: { text: "The text remains in the same position if the image cannot be downloaded.", epistemic: "synthesis", sourceRefs: [] } }] }],
      speakerNotes: { talkingPoints: [], caveatsAndSources: [] }, sourceTopicIds: [], sourceHashes: {} };
    deck.slides = [source];
    const layout = computeSlideLayout(source, getPresentationTheme("editorial-porcelain"));
    const cards = layout.blockRects[0].contentLayout!;
    if (cards.kind !== "cards") throw new Error("Expected cards");
    const geometries: string[] = [];
    try {
      for (const mode of ["embedded", "proxy", "failure"] as const) {
        doc.assets["card-asset"] = { resourceId: "card-asset", mimeType: "image/png", dataBase64: mode === "embedded" ? png : "",
          externalUrl: "https://image.example.test/card.png", sourceUrl: "https://source.example.test/card", sha256: "1".repeat(64), width: 1, height: 1 };
        vi.stubGlobal("fetch", vi.fn(async (url: string) => {
          if (mode === "proxy" && url.startsWith("/proxy")) return new Response(Uint8Array.from(atob(png), char => char.charCodeAt(0)), { headers: { "content-type": "image/png" } });
          throw new Error("offline");
        }));
        const report = vi.fn();
        const original = JSON.stringify(deck);
        const archive = unzipPptx(await exportPitchV2ToPptx(doc, deck, "image.pptx", { locale: "en", themeId: "editorial-porcelain", outputMode: "uint8array",
          proxyUrlBuilder: url => `/proxy?url=${encodeURIComponent(url)}`, onDeliveryReport: report }) as Uint8Array);
        const xml = archive["ppt/slides/slide1.xml"];
        const body = xml.match(/<p:sp>.*?<\/p:sp>/gs)!.find(shape => shape.includes('name="pitch:0:0:body"'))!;
        geometries.push(body.match(/<a:xfrm>.*?<\/a:xfrm>/s)![0]);
        const imageShape = mode === "failure" ? xml.match(/<p:sp>.*?<\/p:sp>/gs)!.find(shape => shape.includes(":image-placeholder"))!
          : xml.match(/<p:pic>.*?<\/p:pic>/gs)!.find(shape => shape.includes(":image"))!;
        const rect = cards.items[0].imageRect!;
        expect(imageShape).toContain(`<a:off x="${Math.round(rect.xIn * 914400)}" y="${Math.round(rect.yIn * 914400)}"`);
        expect(imageShape).toContain(`<a:ext cx="${Math.round(rect.wIn * 914400)}" cy="${Math.round(rect.hIn * 914400)}"`);
        expect(report.mock.calls[0][0]).toMatchObject({ totalImages: 1, embeddedImageCount: mode === "failure" ? 0 : 1, proxiedImageCount: mode === "proxy" ? 1 : 0 });
        expect(report.mock.calls[0][0].failedImages).toHaveLength(mode === "failure" ? 1 : 0);
        expect(archive["ppt/notesSlides/notesSlide1.xml"]).toContain("https://source.example.test/card");
        if (mode === "failure") expect(archive["ppt/notesSlides/notesSlide1.xml"]).toContain("Image unavailable");
        expect(JSON.stringify(deck)).toBe(original);
      }
    } finally { vi.unstubAllGlobals(); }
    expect(new Set(geometries).size).toBe(1);
  });

  it("fits footer takeaways and sheet-title fallbacks to one shared line with separate warning and counter slots", async () => {
    const doc = buildRichTestDoc();
    doc.sheets[0].title = "Project title retains the full source context and editorial review scope. ".repeat(3).trim();
    const deck = resolveActivePitchDeck(doc, { locale: "en" });
    const theme = getPresentationTheme("editorial-porcelain");
    const fullFooter = "Capacity reached; some detail is omitted. Preserve the original qualifications and review all source notes before accepting the next decision. ".repeat(3).trim();
    const source: PitchSlideV2 = { slideId: "footer-source", archetype: "structured-list", headline: "Footer fitting", headlineEpistemic: "synthesis",
      blocks: [{ kind: "bullets", id: "footer-list", items: [{ lead: "Review the evidence" }] }],
      footerTakeaway: { text: fullFooter, epistemic: "placeholder", sourceRefs: [] },
      speakerNotes: { talkingPoints: [], caveatsAndSources: [] }, sourceTopicIds: [], sourceHashes: {} };
    const fallback = structuredClone(source); fallback.slideId = "footer-fallback"; delete fallback.footerTakeaway;
    deck.slides = [source, fallback];
    const original = JSON.stringify(deck);
    const archive = unzipPptx(await exportPitchV2ToPptx(doc, deck, "footer.pptx", { locale: "en", themeId: theme.id, outputMode: "uint8array" }) as Uint8Array);
    for (const [index, raw] of deck.slides.entries()) {
      const layout = computeSlideLayout(raw, theme);
      const footer = layout.footerTakeaway ?? fitPitchFooterText(doc.sheets[0].title, layout);
      const html = renderToStaticMarkup(React.createElement(SlideRenderer, { doc, slide: raw, theme, slideIndex: index, totalSlides: 2, locale: "en", mode: "present" }));
      expect(html).toContain(footer.text);
      expect(footer.maxLines).toBe(1);
      expect(footer.text.endsWith("…")).toBe(true);
      const xml = archive[`ppt/slides/slide${index + 1}.xml`];
      const shapes = xml.match(/<p:sp>.*?<\/p:sp>/gs)!;
      const text = shapes.find(shape => shape.includes(`name="pitch:${raw.slideId}:footer:takeaway"`))!;
      expect(text).toContain(footer.text);
      expect(text).toContain(`<a:off x="${Math.round(footer.rect.xIn * 914400)}" y="${Math.round(footer.rect.yIn * 914400)}"`);
      expect(text).toContain(`<a:ext cx="${Math.round(footer.rect.wIn * 914400)}" cy="${Math.round(footer.rect.hIn * 914400)}"`);
      expect(text).toContain(`<a:spcPts val="${Math.round(footer.lineHeightPx * 60)}"`);
      expect(text).toContain('wrap="none"');
      expect(text).not.toContain("normAutofit");
      const counter = shapes.find(shape => shape.includes(`name="pitch:${raw.slideId}:footer:counter"`))!;
      expect(counter).toContain(`y="${Math.round(layout.footerCounterTextRect.yIn * 914400)}"`);
      expect(counter).toContain('rIns="60960"'); // Same 8px inset used in the HTML counter.
      expect(counter).toContain('wrap="none"');
      expect(footer.rect.x + footer.rect.w).toBeLessThan(layout.footerCounterTextRect.x);
      if (layout.footerWarningRect) expect(footer.rect.x + footer.rect.w).toBeLessThan(layout.footerWarningRect.x);
    }
    expect(archive["ppt/notesSlides/notesSlide1.xml"]).toContain(fullFooter);
    expect(JSON.stringify(deck)).toBe(original);
  });

  it("keeps the deck capacity disclosure visible in presentation and the exported PowerPoint", async () => {
    const root = createTopic("root", "Program review", {
      children: Array.from({ length: 40 }, (_, index) => createTopic(`branch-${index}`, `Program ${index + 1}`, {
        children: [createTopic(`detail-${index}`, `Delivery detail ${index + 1}`)],
      })),
    });
    const doc = createDocument([createSheet("capacity", "Program review", root)]);
    const original = JSON.stringify(doc);
    const deck = resolveActivePitchDeck(doc, { locale: "en" });
    expect(deck.slides).toHaveLength(30);
    const disclosure = deck.slides[0].footerTakeaway?.text;
    expect(disclosure).toContain("30-slide limit reached");
    expect(disclosure).toContain("some content is omitted");
    expect(PitchDeckV2Schema.safeParse(deck).success).toBe(true);
    const html = renderToStaticMarkup(React.createElement(SlideRenderer, {
      doc, slide: deck.slides[0], theme: getPresentationTheme("executive-slate"),
      slideIndex: 0, totalSlides: deck.slides.length, locale: "en", mode: "present", readOnly: true,
    }));
    expect(html).toContain("30-slide limit reached; some content is omitted.");
    const bytes = await exportPitchV2ToPptx(doc, deck, "capacity.pptx", {
      locale: "en", outputMode: "uint8array",
    });
    const archive = unzipPptx(bytes as Uint8Array);
    expect(archive["ppt/slides/slide1.xml"]).toContain("30-slide limit reached; some content is omitted.");
    expect(archive["ppt/notesSlides/notesSlide1.xml"]).toContain(disclosure);
    expect(JSON.stringify(doc)).toBe(original);
  });

  it("keeps mixed-evidence conversion warnings in Studio and the delivered PowerPoint notes", async () => {
    const doc = createDocument([createSheet("fidelity", "Decision review", createTopic("root", "Decision review"))]);
    const deck = resolveActivePitchDeck(doc, { locale: "en" });
    const warning = "The cost estimate has not been verified against the source.";
    const slide: PitchSlideV2 = {
      ...deck.slides[0],
      slideId: "mixed-evidence",
      archetype: "comparison-matrix",
      headline: "Decision options",
      blocks: [{
        kind: "table", id: "options", columns: ["Option", "Cost"],
        rows: [{ cells: [
          { text: "Option A", epistemic: "source", sourceRefs: [{ topicId: "root", field: "title" }] },
          {
            text: "Estimate pending", epistemic: "placeholder", sourceRefs: [],
            placeholderPrompt: "Verify the cost estimate", groundingWarning: warning,
          },
        ] }],
      }],
      speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
    };
    const converted = convertSlideArchetype(slide, "bento-grid", "en");
    const convertedDeck = { ...deck, slides: [converted] };
    expect(PitchDeckV2Schema.safeParse(convertedDeck).success).toBe(true);
    const cards = converted.blocks.find((block) => block.kind === "cards");
    expect(cards?.items[0].body.epistemic).toBe("placeholder");
    expect(cards?.items[0].body.groundingWarning).toContain(warning);
    const html = renderToStaticMarkup(React.createElement(SlideRenderer, {
      doc, slide: converted, theme: getPresentationTheme("executive-slate"),
      slideIndex: 0, totalSlides: 1, locale: "en", mode: "studio", readOnly: true,
    }));
    expect(html).toContain("Estimate pending");
    expect(html).toContain(getEditorMessages("en").pitch.badgeVerify);
    const bytes = await exportPitchV2ToPptx(doc, convertedDeck, "fidelity.pptx", {
      locale: "en", outputMode: "uint8array",
    });
    const archive = unzipPptx(bytes as Uint8Array);
    const notes = Object.entries(archive).filter(([name]) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(name))
      .map(([, xml]) => xml).join("\n");
    expect(notes).toContain(warning);
    expect(archive["ppt/slides/slide1.xml"]).toContain("Estimate pending");
    expect(slide.blocks[0]).toMatchObject({ kind: "table" });
    expect(slide.speakerNotes.caveatsAndSources).toEqual([]);
  });

  it("delivers chart values and evidence context moved out of a dense slide in PowerPoint notes", async () => {
    const doc = createDocument([createSheet("density", "Research review", createTopic("root", "Research review"))]);
    const deck = resolveActivePitchDeck(doc, { locale: "en" });
    const slide: PitchSlideV2 = {
      ...deck.slides[0], slideId: "dense-evidence", archetype: "structured-list", headline: "Research review",
      blocks: [
        ...["Context", "Method", "Limitations"].map((label, index) => ({
          kind: "callout" as const, id: `context-${index}`, tone: "thesis" as const, label,
          content: { text: `${label} for the research`, epistemic: "synthesis" as const, sourceRefs: [] },
        })),
        {
          kind: "visual-media", id: "supporting-chart", mediaKind: "chart", chartType: "bar",
          categories: ["Cohort Alpha", "Cohort Beta"], series: [{ name: "Response time", values: [173, 291] }],
          unit: "ms", sampleNote: "Synthetic requests only",
          caption: { text: "Preliminary observations", epistemic: "placeholder", sourceRefs: [],
            groundingWarning: "Validate these observations against the original study." },
        },
      ],
      speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
    };
    const before = structuredClone(slide);
    const bytes = await exportPitchV2ToPptx(doc, { ...deck, slides: [slide] }, "density.pptx", {
      locale: "en", outputMode: "uint8array",
    });
    const archive = unzipPptx(bytes as Uint8Array);
    const notes = archive["ppt/notesSlides/notesSlide1.xml"];
    for (const detail of ["Cohort Alpha", "Cohort Beta", "173", "291", "Response time", "ms",
      "Synthetic requests only", "Validate these observations against the original study."]) {
      expect(notes).toContain(detail);
    }
    expect(slide).toEqual(before);
  });

  it("rejects all-hidden decks instead of downloading an empty PowerPoint", async () => {
    const doc = buildRichTestDoc();
    const deck = resolveActivePitchDeck(doc, { locale: "en" });
    deck.slides = deck.slides.map((slide) => ({ ...slide, hidden: true }));
    await expect(exportPitchV2ToPptx(doc, deck, "hidden.pptx", { outputMode: "uint8array" }))
      .rejects.toThrow("Include at least one slide");
  });

  it("resolves persisted sheet.pitchDeck when present and falls back to offline Smart Compile otherwise", () => {
    const doc = buildRichTestDoc();
    const offline = resolveActivePitchDeck(doc, { locale: "zh", appearance: "light" });
    expect(offline.version).toBe(2);
    expect(offline.mode).toBe("offline_smart");
    expect(offline.slides.length).toBeGreaterThanOrEqual(4);
    expect(PitchDeckV2Schema.safeParse(offline).success).toBe(true);

    // Persisted pitchDeck takes precedence
    const persistedDeck: PitchDeckV2 = {
      ...offline,
      title: "Persisted Executive Deck",
      mode: "ai_synthesized",
    };
    doc.sheets[0].pitchDeck = persistedDeck;
    const resolved = resolveActivePitchDeck(doc, { locale: "zh" });
    expect(resolved.title).toBe("Persisted Executive Deck");
    expect(resolved.mode).toBe("ai_synthesized");

    // Theme override applies cleanly without mutating persisted deck
    const themed = resolveActivePitchDeck(doc, { locale: "zh", themeId: "executive-slate" });
    expect(themed.theme.themeId).toBe("executive-slate");
    expect(doc.sheets[0].pitchDeck.theme.themeId).toBe("editorial-porcelain");
  });

  it("supports lossless compatible archetype switching across bento-grid, structured-list, timeline-roadmap, and table", () => {
    const doc = buildRichTestDoc();
    const deck = resolveActivePitchDeck(doc, { locale: "en" });
    const listOrCardsSlide =
      deck.slides.find((s) => s.archetype === "bento-grid" || s.archetype === "structured-list") ??
      deck.slides[1];

    const compatible = getCompatibleArchetypes(listOrCardsSlide.archetype);
    expect(compatible).toContain("structured-list");
    expect(compatible).toContain("bento-grid");

    const asTimeline = convertSlideArchetype(listOrCardsSlide, "timeline-roadmap", "en");
    expect(asTimeline.archetype).toBe("timeline-roadmap");
    expect(asTimeline.blocks[0]?.kind).toBe("timeline");
    expect(asTimeline.userEdited).toBe(true);

    const asTable = convertSlideArchetype(asTimeline, "comparison-matrix", "en");
    expect(asTable.archetype).toBe("comparison-matrix");
    expect(asTable.blocks[0]?.kind).toBe("table");

    const asCards = convertSlideArchetype(asTable, "bento-grid", "en");
    expect(asCards.archetype).toBe("bento-grid");
    expect(asCards.blocks[0]?.kind).toBe("cards");
  });

  it("renders all curated presentation themes and canonical archetypes cleanly via SlideRenderer", () => {
    const doc = buildRichTestDoc();
    const deck = resolveActivePitchDeck(doc, { locale: "zh" });

    for (const themeSpec of PITCH_THEME_LIST) {
      for (let i = 0; i < deck.slides.length; i++) {
        const html = renderToStaticMarkup(
          React.createElement(SlideRenderer, {
            doc,
            slide: deck.slides[i],
            theme: themeSpec,
            slideIndex: i,
            totalSlides: deck.slides.length,
            locale: "zh",
            mode: "studio",
            showEpistemicBadges: true,
          }),
        );
        expect(html).toContain(deck.slides[i].slideId);
        expect(html).toContain("1600px");
        expect(html).toContain("900px");
      }
    }

    // Also verify Phase-2 quote + visual-media blocks render gracefully
    const phase2Slide: PitchSlideV2 = {
      slideId: "slide-phase2",
      archetype: "evidence-quote",
      headline: "Customer Evidence & Chart",
      headlineEpistemic: "source",
      blocks: [
        {
          kind: "quote",
          id: "q1",
          verbatim: "Latency dropped from 68ms to 12ms after edge rollout.",
          attribution: "VP Engineering",
          locator: "Interview #4",
        },
        {
          kind: "visual-media",
          id: "vm1",
          mediaKind: "chart",
          chartType: "col",
          categories: ["Q1", "Q2", "Q3"],
          series: [{ name: "Latency", values: [68, 34, 12] }],
          unit: "ms",
        },
      ],
      speakerNotes: { talkingPoints: ["Highlight latency improvement"], caveatsAndSources: [] },
      sourceTopicIds: ["root"],
      sourceHashes: {},
    };
    const html = renderToStaticMarkup(
      React.createElement(SlideRenderer, {
        doc,
        slide: phase2Slide,
        theme: getPresentationTheme("obsidian-atelier"),
        slideIndex: 0,
        totalSlides: 1,
        locale: "en",
        mode: "present",
      }),
    );
    expect(html).toContain("Latency dropped from 68ms to 12ms");
    expect(html).toContain("<svg");
  });

  it("exports valid LAYOUT_WIDE (13.333x7.5in) PPTX XML with native tables, speaker notes, CJK text, and safe externalUrl fallback", async () => {
    const doc = buildRichTestDoc();
    const deck = resolveActivePitchDeck(doc, { locale: "zh", themeId: "executive-slate" });

    // Inject a visual-media slide referencing an unreachable externalUrl + long overflow text
    const extImageSlide: PitchSlideV2 = {
      slideId: "slide-ext-img",
      archetype: "split-insight-visual",
      headline: "外部图片离线回退与溢出测试",
      headlineEpistemic: "source",
      blocks: [
        {
          kind: "bullets",
          id: "b-overflow",
          items: [
            {
              lead: "任务状态保留",
              status: "blocked",
              badge: "P1",
              detail: {
                text: "这是一段包含大量中文细节的测试文本，用于验证内容超出单页合理字数时会自动迁移至演讲者备注中，避免幻灯片文字溢出裁切。".repeat(3),
                epistemic: "source",
                sourceRefs: [{ topicId: "r1", field: "note" }],
              },
            },
          ],
        },
        {
          kind: "visual-media",
          id: "vm-ext",
          mediaKind: "image",
          resourceId: "asset-ext",
          caption: {
            text: "外链架构图预览",
            epistemic: "source",
            sourceRefs: [{ topicId: "root", field: "title" }],
          },
        },
      ],
      speakerNotes: {
        openingHook: "开场说明外链图片降级行为。",
        talkingPoints: ["确认阻塞任务状态标签清晰可见。"],
        caveatsAndSources: ["Source: https://source.example.test/meetings/42#decision"],
      },
      sourceTopicIds: ["r1"],
      sourceHashes: {},
    };

    const fullDeck: PitchDeckV2 = {
      ...deck,
      slides: [...deck.slides, extImageSlide],
    };

    const bytes = await exportPitchV2ToPptx(doc, fullDeck, "test.pptx", {
      locale: "zh",
      themeId: "executive-slate",
      outputMode: "uint8array",
    });

    expect(bytes).toBeInstanceOf(Uint8Array);
    const archive = unzipPptx(bytes as Uint8Array);

    // 1. Wide 16:9 slide size (13.333 × 7.5 in => 12192000 × 6858000 EMU)
    const presentationXml = archive["ppt/presentation.xml"];
    expect(presentationXml).toContain('cx="12192000"');
    expect(presentationXml).toContain('cy="6858000"');

    // 2. Slide XMLs include native <a:tbl> tables and CJK content + task status text
    const slideXmls = Object.entries(archive)
      .filter(([name]) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
      .map(([, xml]) => xml);
    expect(slideXmls.length).toBe(fullDeck.slides.length);
    expect(slideXmls.some((xml) => xml.includes("<a:tbl>"))).toBe(true);
    expect(slideXmls.some((xml) => xml.includes("Q3 架构演进与决策汇报"))).toBe(true);
    expect(slideXmls.some((xml) => xml.includes("[阻塞]"))).toBe(true);
    expect(slideXmls.some((xml) => xml.includes("Microsoft YaHei"))).toBe(true);

    // 3. Speaker notes preserve citations, source URLs, and layout overflow text
    const notesXmls = Object.entries(archive)
      .filter(([name]) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(name))
      .map(([, xml]) => xml);
    expect(notesXmls.length).toBeGreaterThan(0);
    expect(notesXmls.some((xml) => xml.includes("https://source.example.test/meetings/42#decision"))).toBe(true);
    expect(notesXmls.some((xml) => xml.includes("Additional Detail"))).toBe(true);

    // 4. Unified exportPitchToPptx entry point produces valid PPTX bytes too
    const unifiedBytes = await exportPitchToPptx(doc, "unified.pptx", {
      locale: "en",
      appearance: "dark",
      outputMode: "uint8array",
    });
    expect(unifiedBytes).toBeInstanceOf(Uint8Array);
    const unifiedArchive = unzipPptx(unifiedBytes as Uint8Array);
    expect(unifiedArchive["ppt/presentation.xml"]).toBeDefined();
  });

  it("renders all 4 Phase-2 archetypes across all 6 curated themes + brandAccent and exports native OOXML charts with dark-theme contrast", async () => {
    const doc = buildRichTestDoc();
    expect(PITCH_THEME_LIST).toHaveLength(6);

    const kpiSlide: PitchSlideV2 = {
      slideId: "slide-kpi",
      archetype: "kpi-scorecard",
      variant: "3-up-hero",
      headline: "Core Edge Telemetry KPIs",
      headlineEpistemic: "source",
      blocks: [
        {
          kind: "cards",
          id: "kpi-cards",
          items: [
            {
              id: "k1",
              title: "P99 Read Latency",
              badge: "Edge D1",
              metric: { value: "12", unit: "ms", delta: "-82%", sample: "n=10,000 requests" },
              body: { text: "Measured across 3 global PoPs", epistemic: "source", sourceRefs: [{ topicId: "opt-a" }] },
            },
            {
              id: "k2",
              title: "Monthly Compute Cost",
              badge: "Budget",
              metric: { value: "$45", unit: "/mo", delta: "-89%" },
              body: { text: "Replaces $420 centralized RDS cluster", epistemic: "source", sourceRefs: [{ topicId: "opt-b" }] },
            },
          ],
        },
      ],
      speakerNotes: { talkingPoints: ["Highlight 82% latency reduction"], caveatsAndSources: [] },
      sourceTopicIds: ["opt-a", "opt-b"],
      sourceHashes: {},
    };

    const quadrantSlide: PitchSlideV2 = {
      slideId: "slide-quad",
      archetype: "quadrant-2x2",
      variant: "labeled-quadrants",
      headline: "Initiative Prioritization Matrix",
      headlineEpistemic: "source",
      blocks: [
        {
          kind: "quadrant",
          id: "quad-1",
          xAxis: ["Low Effort", "High Effort"],
          yAxis: ["Low Impact", "High Impact"],
          quadrantLabels: ["Strategic Bets", "Quick Wins", "Monitor", "Reconsider"],
          items: [
            {
              id: "qi-1",
              label: "Edge D1 Migration",
              quadrant: "q1",
              rationale: { text: "High ROI with manageable rollout scope", epistemic: "source", sourceRefs: [{ topicId: "opt-a" }] },
              badge: "P1",
            },
            {
              id: "qi-2",
              label: "Zero-Downtime Cutover",
              quadrant: "q2",
              rationale: { text: "Immediate stability win", epistemic: "source", sourceRefs: [{ topicId: "m2" }] },
            },
          ],
        },
      ],
      speakerNotes: { talkingPoints: ["Focus on Q1 and Q2 first"], caveatsAndSources: [] },
      sourceTopicIds: ["opt-a", "m2"],
      sourceHashes: {},
    };

    const chartTypes = ["bar", "col", "line", "doughnut"] as const;
    const splitChartSlides: PitchSlideV2[] = chartTypes.map((chartType, idx) => ({
      slideId: `slide-chart-${chartType}`,
      archetype: "split-insight-visual",
      variant: idx % 2 === 0 ? "media-right" : "media-left",
      headline: `Latency Benchmark (${chartType})`,
      headlineEpistemic: "source",
      blocks: [
        {
          kind: "bullets",
          id: `b-${chartType}`,
          items: [
            {
              lead: "Consistent edge advantage",
              detail: { text: "Edge stays under 15ms across regions", epistemic: "source", sourceRefs: [{ topicId: "opt-a" }] },
            },
          ],
        },
        {
          kind: "visual-media",
          id: `vm-${chartType}`,
          mediaKind: "chart",
          chartType,
          categories: ["US-East", "EU-West", "AP-East"],
          series: [{ name: "Latency", values: [11, 14, 12] }],
          unit: "ms",
          sampleNote: "Synthetic benchmark n=10k",
          caption: { text: "Regional p99 latency", epistemic: "source", sourceRefs: [{ topicId: "opt-a" }] },
        },
      ],
      speakerNotes: { talkingPoints: ["Compare regional telemetry"], caveatsAndSources: [] },
      sourceTopicIds: ["opt-a"],
      sourceHashes: {},
    }));

    const quoteSlide: PitchSlideV2 = {
      slideId: "slide-quote",
      archetype: "evidence-quote",
      variant: "evidence-plus-implication",
      headline: "Direct Evidence from Pilot Review",
      headlineEpistemic: "source",
      blocks: [
        {
          kind: "quote",
          id: "q-ev",
          verbatim: "The team kept the Friday date after the vendor call.",
          attribution: "Pilot minutes",
          locator: "Lines 1–2",
          implication: { text: "Release window holds firm", epistemic: "source", sourceRefs: [{ topicId: "r1" }] },
        },
        {
          kind: "callout",
          id: "c-imp",
          tone: "thesis",
          label: "So What / Implication",
          content: { text: "Proceed with Friday launch gate", epistemic: "source", sourceRefs: [{ topicId: "r1" }] },
        },
      ],
      speakerNotes: { talkingPoints: ["Quote pilot minutes verbatim"], caveatsAndSources: [] },
      sourceTopicIds: ["r1"],
      sourceHashes: {},
    };

    const phase2Slides = [kpiSlide, quadrantSlide, ...splitChartSlides, quoteSlide];

    // 1. SSR render across all 6 themes (including midnight-tech, minimal-ink, warm-studio) + custom brandAccent
    for (const themeId of [
      "editorial-porcelain",
      "obsidian-atelier",
      "executive-slate",
      "midnight-tech",
      "minimal-ink",
      "warm-studio",
    ] as const) {
      const themeSpec = getPresentationTheme(themeId, undefined, "#0F766E");
      for (let i = 0; i < phase2Slides.length; i++) {
        const html = renderToStaticMarkup(
          React.createElement(SlideRenderer, {
            doc,
            sheetId: "sheet-main",
            slide: phase2Slides[i],
            theme: themeSpec,
            slideIndex: i,
            totalSlides: phase2Slides.length,
            locale: "en",
            mode: "studio",
            showEpistemicBadges: true,
          }),
        );
        expect(html).toContain(phase2Slides[i].slideId);
      }
    }

    // 2. PPTX export on dark theme `midnight-tech` -> verify native OOXML charts + readable light axis colors + quadrant + KPI + quote
    const phase2Deck: PitchDeckV2 = {
      version: 2,
      deckId: "deck-phase2",
      title: "Phase 2 Visual Deck",
      mode: "offline_smart",
      theme: { themeId: "midnight-tech", brandAccent: "#22D3EE" },
      slides: phase2Slides,
      generatedAt: new Date().toISOString(),
    };

    const pptxBytes = await exportPitchV2ToPptx(doc, phase2Deck, "phase2-dark.pptx", {
      locale: "en",
      themeId: "midnight-tech",
      outputMode: "uint8array",
    });

    expect(pptxBytes).toBeInstanceOf(Uint8Array);
    const archive = unzipPptx(pptxBytes as Uint8Array);

    // PptxGenJS numbers charts across all exports in the process. Verify every
    // chart in this archive rather than assuming this is the first export.
    const charts = Object.entries(archive).filter(([name]) => /^ppt\/charts\/chart\d+\.xml$/.test(name));
    expect(charts).toHaveLength(chartTypes.length);
    const horizontalCharts = charts.filter(([, xml]) => xml.includes('barDir val="bar"'));
    expect(horizontalCharts).toHaveLength(1);
    const chartXml = horizontalCharts[0][1];
    // Keep the existing horizontal-chart axis and label contrast assertions.
    expect(chartXml).toContain("CBD5E1");
    expect(chartXml).toContain("F8FAFC");
    expect(chartXml).not.toContain('val="000000"');

    const allSlideXml = Object.entries(archive)
      .filter(([name]) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
      .map(([, xml]) => xml)
      .join("\n");

    // Quadrant axes & item labels present
    expect(allSlideXml).toContain("Low Effort");
    expect(allSlideXml).toContain("High Effort");
    expect(allSlideXml).toContain("Low Impact");
    expect(allSlideXml).toContain("High Impact");
    expect(allSlideXml).toContain("Edge D1 Migration");

    // KPI scorecard numeral & delta present
    expect(allSlideXml).toContain("P99 Read Latency");
    expect(allSlideXml).toContain("-82%");

    // Evidence quote verbatim & attribution present
    expect(allSlideXml).toContain("The team kept the Friday date after the vendor call.");
    expect(allSlideXml).toContain("Pilot minutes");
  });

  it("hardening: 10-language Pitch i18n overrides, fractional PitchChart scales, and stale-slide PPTX export guard", async () => {
    // 1. Every supported locale has non-empty, localized Pitch studio strings (not falling back verbatim to en/zh)
    await Promise.all(SUPPORTED_LOCALES.map((loc) => ensureEditorLocale(loc)));
    const zhPitch = getEditorMessages("zh").pitch;
    const enPitch = getEditorMessages("en").pitch;
    for (const loc of SUPPORTED_LOCALES) {
      const pm = getEditorMessages(loc).pitch;
      expect(pm.modeSetup.length).toBeGreaterThan(0);
      expect(pm.exportPptx.length).toBeGreaterThan(0);
      expect(pm.exportReadinessTitle.length).toBeGreaterThan(0);
      expect(pm.exportReadinessPlaceholderItem(2, 1).length).toBeGreaterThan(0);
      expect(pm.exportReadinessStaleItem(1, 1).length).toBeGreaterThan(0);
      expect(pm.quadrantDefaultLabels).toHaveLength(4);
      if (loc === "zh-TW") {
        expect(pm.exportPptx).not.toBe(zhPitch.exportPptx);
      } else if (loc !== "zh" && loc !== "en") {
        expect(pm.smartCompileBtn).not.toBe(enPitch.smartCompileBtn);
        expect(pm.exportReadinessTitle).not.toBe(enPitch.exportReadinessTitle);
      }
    }

    // 2. SlideRenderer localizes badges and controls for Japanese (ja) rather than hardcoding zh/en
    const doc = buildRichTestDoc();
    const themeSpec = getPresentationTheme("editorial-porcelain");
    const jaSlide: PitchSlideV2 = {
      slideId: "slide-ja",
      archetype: "structured-list",
      headline: "検証ステータス",
      headlineEpistemic: "synthesis",
      blocks: [
        {
          kind: "bullets",
          id: "b-ja",
          items: [
            {
              lead: "重要確認項目",
              status: "blocked",
              detail: {
                text: "数値の再確認が必要",
                epistemic: "placeholder",
                sourceRefs: [{ topicId: "opt-a" }],
              },
            },
          ],
        },
      ],
      speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
      sourceTopicIds: ["opt-a"],
      sourceHashes: {},
    };
    const jaHtml = renderToStaticMarkup(
      React.createElement(SlideRenderer, {
        doc,
        sheetId: "sheet-main",
        slide: jaSlide,
        theme: themeSpec,
        slideIndex: 0,
        totalSlides: 1,
        locale: "ja",
        mode: "studio",
        showEpistemicBadges: true,
        onPatchSlide: () => {},
        onResearchGap: () => {},
      }),
    );
    expect(jaHtml).toContain("要確認");
    expect(jaHtml).toContain("ブロック中");
    expect(jaHtml).toContain("Web 調査");

    // 3. PitchChart handles fractional doughnut totals (< 1) and fractional bar axis ticks accurately
    const donutHtml = renderToStaticMarkup(
      React.createElement(PitchChart, {
        chartType: "doughnut",
        categories: ["Alpha", "Beta"],
        series: [{ name: "Share", values: [0.2, 0.3] }],
        theme: themeSpec,
      }),
    );
    expect(donutHtml).toContain("0.5");
    expect(donutHtml).toContain("Share of total: 40%");
    expect(donutHtml).toContain("Share of total: 60%");

    const fracBarHtml = renderToStaticMarkup(
      React.createElement(PitchChart, {
        chartType: "bar",
        categories: ["A", "B"],
        series: [{ name: "Score", values: [0.25, 0.75] }],
        theme: themeSpec,
      }),
    );
    // Both renderers now use the same finite, evenly spaced core domain.
    expect([...fracBarHtml.matchAll(/data-chart-label="tick"[^>]*>(.*?)<\/text>/g)].map(match => match[1]))
      .toEqual(["0", "0.25", "0.5", "0.75", "1"]);

    // Fractional vertical column & line charts also keep precision (never collapse to 0/1)
    const fracColHtml = renderToStaticMarkup(
      React.createElement(PitchChart, {
        chartType: "col",
        categories: ["A", "B"],
        series: [{ name: "Ratio", values: [0.25, 0.75] }],
        theme: themeSpec,
      }),
    );
    expect([...fracColHtml.matchAll(/data-chart-label="tick"[^>]*>(.*?)<\/text>/g)].map(match => match[1]))
      .toEqual(["0", "0.25", "0.5", "0.75", "1"]);

    const fracLineHtml = renderToStaticMarkup(
      React.createElement(PitchChart, {
        chartType: "line",
        categories: ["Q1", "Q2"],
        series: [{ name: "Trend", values: [0.2, 0.8] }],
        theme: themeSpec,
      }),
    );
    expect(fracLineHtml).toContain("fill-opacity");

    // Dramatic dark-hero cover uses bgHero and slide progress bar while keeping hover-reveal controls in Studio
    const heroHtml = renderToStaticMarkup(
      React.createElement(SlideRenderer, {
        doc,
        sheetId: "sheet-main",
        slide: resolveActivePitchDeck(doc, { locale: "zh" }).slides[0],
        theme: themeSpec,
        slideIndex: 0,
        totalSlides: 5,
        locale: "zh",
        mode: "studio",
        onPatchSlide: () => {},
      }),
    );
    expect(heroHtml).toContain("lm-pitch-stage");
    expect(heroHtml).toContain("rgb(22, 24, 40)"); // editorial-porcelain bgHero #161828

    // All 10 locales include new Pitch studio presenter/overview/template labels
    for (const loc of SUPPORTED_LOCALES) {
      const pm = getEditorMessages(loc).pitch;
      expect(pm.overviewGridBtn.length).toBeGreaterThan(0);
      expect(pm.presenterConsole.length).toBeGreaterThan(0);
      expect(pm.addSlideTemplateHeading.length).toBeGreaterThan(0);
    }

    // 4. exportPitchV2ToPptx adds stale-source re-verification note when source topic hash drifted
    const staleDeck: PitchDeckV2 = {
      version: 2,
      deckId: "deck-stale-pptx",
      title: "Stale Export Guard",
      mode: "offline_smart",
      theme: { themeId: "editorial-porcelain" },
      slides: [
        {
          slideId: "s-stale-1",
          archetype: "structured-list",
          headline: "Old confirmed conclusion",
          headlineEpistemic: "source",
          blocks: [
            {
              kind: "bullets",
              id: "b-1",
              items: [
                {
                  lead: "Latency claim",
                  detail: { text: "12ms edge read", epistemic: "source", sourceRefs: [{ topicId: "opt-a" }] },
                },
              ],
            },
          ],
          speakerNotes: { talkingPoints: ["Check latest measurement"], caveatsAndSources: [] },
          sourceTopicIds: ["opt-a"],
          sourceHashes: { "opt-a": "000000000000" },
        },
      ],
      generatedAt: new Date().toISOString(),
    };
    const bytes = await exportPitchV2ToPptx(doc, staleDeck, "stale-check.pptx", {
      sheetId: "sheet-main",
      locale: "en",
      outputMode: "uint8array",
    });
    const archive = unzipPptx(bytes as Uint8Array);
    const notesXml = Object.entries(archive)
      .filter(([name]) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(name))
      .map(([, xml]) => xml)
      .join("\n");
    expect(notesXml).toContain("re-verify claims before presenting as confirmed fact");

    // 5. Visual cards + Hero visual artwork + verified external imageUrl render cleanly and export to PPTX
    const visualDoc = createDocument([
      createSheet("s-vis", "Art Tour", createTopic("root", "Art Tour")),
    ]);
    visualDoc.assets["img-art-1"] = {
      resourceId: "img-art-1",
      mimeType: "image/png",
      width: 400,
      height: 300,
      sha256: "vis123",
      dataBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    };
    const visualDeck: PitchDeckV2 = {
      version: 2,
      deckId: "deck-visual-art",
      title: "Art Tour",
      mode: "offline_smart",
      theme: { themeId: "editorial-porcelain" },
      slides: [
        {
          slideId: "s-hero-art",
          archetype: "hero-cover",
          variant: "editorial-split-visual",
          scqaStage: "cover",
          eyebrow: "CURATED VISUAL GUIDE",
          headline: "Van Gogh Masterpieces",
          headlineEpistemic: "source",
          subheadline: "From Nuenen candlelight to Saint-Rémy night skies",
          blocks: [
            {
              kind: "visual-media",
              id: "hero-img",
              mediaKind: "image",
              resourceId: "img-art-1",
              imageFit: "cover",
              caption: { text: "The Starry Night", epistemic: "source", sourceRefs: [{ topicId: "root" }] },
            },
            {
              kind: "cards",
              id: "hero-meta",
              items: [
                {
                  id: "m1",
                  title: "4 Curated Chapters",
                  badge: "CHAPTERS",
                  body: { text: "Overview", epistemic: "source", sourceRefs: [{ topicId: "root" }] },
                },
              ],
            },
          ],
          speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
          sourceTopicIds: ["root"],
          sourceHashes: {},
        },
        {
          slideId: "s-gallery-cards",
          archetype: "bento-grid",
          variant: "bento-2x2",
          scqaStage: "evidence",
          eyebrow: "GALLERY",
          headline: "Signature paintings side-by-side",
          headlineEpistemic: "source",
          blocks: [
            {
              kind: "cards",
              id: "gallery-cards",
              items: [
                {
                  id: "gc-1",
                  title: "Sunflowers",
                  badge: "1888 · National Gallery",
                  imageResourceId: "img-art-1",
                  imageAlt: "Sunflowers",
                  body: { text: "Fifteen blooms in layered yellows.", epistemic: "source", sourceRefs: [{ topicId: "root" }] },
                },
                {
                  id: "gc-2",
                  title: "The Starry Night",
                  badge: "1889 · MoMA",
                  imageUrl: "https://upload.wikimedia.org/wikipedia/commons/starry.jpg",
                  imageAlt: "Starry Night",
                  body: { text: "Swirling sky anchored by cypress.", epistemic: "source", sourceRefs: [{ topicId: "root" }] },
                },
              ],
            },
          ],
          speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
          sourceTopicIds: ["root"],
          sourceHashes: {},
        },
      ],
      generatedAt: new Date().toISOString(),
    };

    const heroVisualHtml = renderToStaticMarkup(
      React.createElement(SlideRenderer, {
        doc: visualDoc,
        sheetId: "s-vis",
        slide: visualDeck.slides[0],
        theme: themeSpec,
        slideIndex: 0,
        totalSlides: 2,
        locale: "en",
        mode: "studio",
        onPatchSlide: () => {},
        onOpenImagePicker: () => {},
      }),
    );
    expect(heroVisualHtml).toContain("data:image/png;base64,");
    expect(heroVisualHtml).toContain("Replace");

    const galleryHtml = renderToStaticMarkup(
      React.createElement(SlideRenderer, {
        doc: visualDoc,
        sheetId: "s-vis",
        slide: visualDeck.slides[1],
        theme: themeSpec,
        slideIndex: 1,
        totalSlides: 2,
        locale: "en",
        mode: "studio",
        onPatchSlide: () => {},
        onOpenImagePicker: () => {},
      }),
    );
    expect(galleryHtml).toContain("https://upload.wikimedia.org/wikipedia/commons/starry.jpg");
    expect(galleryHtml).toContain("1888 · National Gallery");

    // All 10 locales include new grounding & image picker labels
    for (const loc of SUPPORTED_LOCALES) {
      const pm = getEditorMessages(loc).pitch;
      expect(pm.groundingModeLabel.length).toBeGreaterThan(0);
      expect(pm.groundingModes.opt_in_web.length).toBeGreaterThan(0);
      expect(pm.imagePickerTitle.length).toBeGreaterThan(0);
      expect(pm.replaceImageBtn.length).toBeGreaterThan(0);
    }

    const visualPptxBytes = await exportPitchV2ToPptx(visualDoc, visualDeck, "visual-art.pptx", {
      sheetId: "s-vis",
      locale: "en",
      outputMode: "uint8array",
    });
    const visualArchive = unzipPptx(visualPptxBytes as Uint8Array);
    // Embedded PNG media files and image relationships exist for both Hero artwork (slide1) & visual card (slide2)
    const mediaFiles = Object.keys(visualArchive).filter((name) => name.startsWith("ppt/media/"));
    expect(mediaFiles.length).toBeGreaterThanOrEqual(2);
    expect(visualArchive["ppt/slides/_rels/slide1.xml.rels"]).toContain("../media/");
    expect(visualArchive["ppt/slides/_rels/slide2.xml.rels"]).toContain("../media/");
    expect(visualArchive["ppt/slides/slide1.xml"]).toContain("<p:pic>");
    expect(visualArchive["ppt/slides/slide2.xml"]).toContain("<p:pic>");
  });

  it("renders SlideThumbnail responsively without overflowing narrow containers or scrollbars", () => {
    const doc = buildRichTestDoc();
    const deck = resolveActivePitchDeck(doc, { locale: "zh" });
    const theme = getPresentationTheme(deck.theme.themeId);

    // Responsive mode (no hardcoded width): fills container via w-full + 16:9 aspect-ratio
    // and keeps the scaled 1600x900 canvas out of normal layout flow (absolute left-0 top-0).
    const responsiveHtml = renderToStaticMarkup(
      React.createElement(SlideThumbnail, {
        doc,
        sheetId: "sheet-main",
        slide: deck.slides[0],
        theme,
        slideIndex: 0,
        totalSlides: deck.slides.length,
        locale: "zh",
      }),
    );
    expect(responsiveHtml).toContain("w-full max-w-full overflow-hidden");
    expect(responsiveHtml).toContain("aspect-ratio:1600 / 900");
    expect(responsiveHtml).toContain("absolute left-0 top-0");

    // Explicit width mode still honors exact requested pixel dimensions
    const fixedHtml = renderToStaticMarkup(
      React.createElement(SlideThumbnail, {
        doc,
        sheetId: "sheet-main",
        slide: deck.slides[0],
        theme,
        slideIndex: 0,
        totalSlides: deck.slides.length,
        locale: "zh",
        width: 160,
      }),
    );
    expect(fixedHtml).toContain("width:160px;height:90px");
    expect(fixedHtml).toContain("transform:scale(0.1)");
  });

  it("preserves sourcePassages across follow-up turns & Pitch Studio, keeps unverified Gap Apply as synthesis, and uses PPTX proxy fallback + delivery report", async () => {
    // 1. Repro: short instruction + 45-paragraph interview sliced initially -> outline confirm / retry / Pitch Studio keep all passages
    const rawInterview = Array.from({ length: 45 }, (_, i) => `Q${i + 1}: Respondent ${i + 1} highlighted bottleneck #${i + 1} with 35% drop-off.`).join("\n\n");
    const initial = buildChatSourcePassages(`Analyze this interview\n\n${rawInterview}`, "User Interviews");
    expect(initial.sourcePassages?.length).toBeGreaterThan(0);

    // Follow-up outline confirm only has short prompt in requestPrompt, yet resolveReusableSourcePassages restores full passages
    const msgs = [
      {
        id: "a-1",
        role: "assistant" as const,
        content: "Review outline",
        requestPrompt: "Analyze this interview",
        requestSourcePassages: initial.sourcePassages,
        steps: [
          {
            id: "web-search",
            phase: "search" as const,
            status: "done" as const,
            title: "Found 1 source",
            researchBrief: "External market benchmark confirms 35% drop-off baseline.",
            sources: [
              {
                title: "Benchmark Study",
                url: "https://bench.example.org/report",
                domain: "bench.example.org",
                sourceType: "docs" as const,
                description: "Baseline study description.",
                descriptionKind: "snippet" as const,
              },
            ],
          },
        ],
      },
      {
        id: "a-2",
        role: "assistant" as const,
        content: "Outline confirmed",
        requestPrompt: "Analyze this interview",
      },
    ];
    const restored = resolveReusableSourcePassages(msgs[1], msgs);
    expect(restored).toEqual(initial.sourcePassages);

    const pitchCtx = collectMapPitchContext(msgs);
    expect(pitchCtx.sourcePassages).toEqual(initial.sourcePassages);
    const first = initial.sourcePassages![0];
    const reused = { ...first, quote: "A different interview", sourceName: "Older report" };
    const combined = collectMapPitchContext(msgs, [reused, first]).sourcePassages!;
    expect(new Set(combined.map((passage) => passage.id)).size).toBe(combined.length);
    expect(combined.filter((passage) => passage.quote === first.quote)).toHaveLength(1);
    expect(combined.find((passage) => passage.sourceName === reused.sourceName)?.quote).toBe(reused.quote);
    expect(pitchCtx.researchContextNotes).toContain("External market benchmark confirms 35% drop-off baseline.");
    expect(pitchCtx.researchContextNotes).toContain("Baseline study description.");

    // 2. Honest Gap Apply UI: unverified result (epistemic: "synthesis", citations: []) MUST NOT become "source"
    const unverifiedGap = {
      slideId: "s1",
      blockId: "b1",
      gapPrompt: "Verify conversion lift",
      candidateText: "Unable to verify exact conversion lift from public web sources.",
      epistemic: "synthesis" as const,
      citations: [],
      usedWebSearch: false,
      caveat: "未找到可验证公开数据，请人工复核。",
    };
    const appliedUnverified = applyGapResearchResultToGrounded(
      { text: "[TBD]", epistemic: "placeholder", sourceRefs: [{ topicId: "opt-a" }], placeholderPrompt: "Fill metric" },
      unverifiedGap,
      "opt-a",
      true,
    );
    expect(appliedUnverified.epistemic).toBe("synthesis");
    expect(appliedUnverified.groundingWarning).toContain("未找到可验证公开数据");
    const unverifiedNotes = mergeGapResearchSpeakerCaveats([], unverifiedGap, true);
    expect(unverifiedNotes[0]).toContain("未找到可验证公开数据");

    // Verified result (epistemic: "source" + citations) upgrades to "source" and appends citation ref + speaker note
    const verifiedGap = {
      slideId: "s1",
      blockId: "b1",
      gapPrompt: "Verify conversion lift",
      candidateText: "Industry study reports 54% completion.",
      epistemic: "source" as const,
      citations: [
        {
          id: "web-1",
          sourceName: "Growth Benchmark",
          sourceKind: "search" as const,
          url: "https://bench.example.org/growth",
          locator: "bench.example.org",
        },
      ],
      usedWebSearch: true,
    };
    const appliedVerified = applyGapResearchResultToGrounded(
      { text: "[TBD]", epistemic: "placeholder", sourceRefs: [{ topicId: "opt-a" }] },
      verifiedGap,
      "opt-a",
      false,
    );
    expect(appliedVerified.epistemic).toBe("source");
    expect(appliedVerified.groundingWarning).toBeUndefined();
    expect(appliedVerified.sourceRefs.some((r) => r.citationId === "web-1")).toBe(true);
    const verifiedNotes = mergeGapResearchSpeakerCaveats([], verifiedGap, false);
    expect(verifiedNotes[0]).toContain("Growth Benchmark");

    // 3. PPTX external image proxy fallback & delivery report
    const tinyPng = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
      0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
      0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00,
      0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
      0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49,
      0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ]);
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("https://cors-blocked.example.org/")) {
        throw new TypeError("Failed to fetch (CORS)");
      }
      if (url.startsWith("/api/assets/proxy?url=") && url.includes("cors-blocked.example.org")) {
        return new Response(tinyPng, { status: 200, headers: { "Content-Type": "image/png" } });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const proxied = await resolveAssetToDataUrlDetailed(
        {
          mimeType: "image/png",
          dataBase64: "",
          externalUrl: "https://cors-blocked.example.org/art.png",
        },
        { proxyUrlBuilder: (u) => `/api/assets/proxy?url=${encodeURIComponent(u)}` },
      );
      expect(proxied.viaProxy).toBe(true);
      expect(proxied.dataUrl).toMatch(/^data:image\/png;base64,/);

      // Export deck containing one proxy-recovered image and one broken image -> report & speaker notes capture both
      const imgDoc = buildRichTestDoc();
      imgDoc.assets["img-proxy-ok"] = {
        resourceId: "img-proxy-ok",
        mimeType: "image/png",
        width: 400,
        height: 300,
        sha256: "okhash",
        dataBase64: "",
        externalUrl: "https://cors-blocked.example.org/art.png",
        sourceUrl: "https://museum.example.org/art",
        alt: "Recovered artwork",
      };
      imgDoc.assets["img-broken"] = {
        resourceId: "img-broken",
        mimeType: "image/png",
        width: 400,
        height: 300,
        sha256: "badhash",
        dataBase64: "",
        externalUrl: "https://dead-link.example.org/missing.png",
        sourceUrl: "https://museum.example.org/missing",
        alt: "Unavailable painting",
      };
      const imgDeck: PitchDeckV2 = {
        version: 2,
        deckId: "deck-img-delivery",
        title: "Image Delivery Check",
        mode: "offline_smart",
        theme: { themeId: "editorial-porcelain" },
        generatedAt: new Date().toISOString(),
        slides: [
          {
            slideId: "s-img-1",
            archetype: "split-insight-visual",
            headline: "Recovered Image",
            headlineEpistemic: "synthesis",
            blocks: [{ kind: "visual-media", id: "v1", mediaKind: "image", resourceId: "img-proxy-ok" }],
            speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
            sourceTopicIds: ["opt-a"],
            sourceHashes: {},
          },
          {
            slideId: "s-img-2",
            archetype: "split-insight-visual",
            headline: "Broken Image",
            headlineEpistemic: "synthesis",
            blocks: [{ kind: "visual-media", id: "v2", mediaKind: "image", resourceId: "img-broken" }],
            speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
            sourceTopicIds: ["opt-a"],
            sourceHashes: {},
          },
        ],
      };

      let report: PptxImageDeliveryReport | undefined;
      const outBytes = await exportPitchV2ToPptx(imgDoc, imgDeck, "delivery.pptx", {
        sheetId: "sheet-main",
        locale: "en",
        outputMode: "uint8array",
        proxyUrlBuilder: (u) => `/api/assets/proxy?url=${encodeURIComponent(u)}`,
        onDeliveryReport: (r) => {
          report = r;
        },
      });
      expect(report).toMatchObject({
        totalImages: 2,
        embeddedImageCount: 1,
        proxiedImageCount: 1,
      });
      expect(report?.failedImages).toHaveLength(1);
      expect(report?.failedImages[0].resourceId).toBe("img-broken");
      const archive = unzipPptx(outBytes as Uint8Array);
      const notesXml = Object.entries(archive)
        .filter(([name]) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(name))
        .map(([, xml]) => xml)
        .join("\n");
      expect(notesXml).toContain("https://museum.example.org/art");
      expect(notesXml).toContain("https://museum.example.org/missing");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
