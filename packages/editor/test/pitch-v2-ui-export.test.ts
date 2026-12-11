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
import {
  createDocument,
  createSheet,
  createTopic,
  getPresentationTheme,
  PITCH_THEME_LIST,
  PitchDeckV2Schema,
  SUPPORTED_LOCALES,
  type MindmapDocument,
  type PitchDeckV2,
  type PitchSlideV2,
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
    expect(html).toContain(disclosure);
    const bytes = await exportPitchV2ToPptx(doc, deck, "capacity.pptx", {
      locale: "en", outputMode: "uint8array",
    });
    const archive = unzipPptx(bytes as Uint8Array);
    expect(archive["ppt/slides/slide1.xml"]).toContain(disclosure);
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

    // Native OOXML chart file must exist inside zip
    const chartXml = archive["ppt/charts/chart1.xml"];
    expect(chartXml).toBeDefined();
    // Dark theme `midnight-tech` uses CBD5E1 (textSecondary) / F8FAFC (textPrimary) — NOT black 000000!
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
    expect(donutHtml).toContain("(40%)");
    expect(donutHtml).toContain("(60%)");

    const fracBarHtml = renderToStaticMarkup(
      React.createElement(PitchChart, {
        chartType: "bar",
        categories: ["A", "B"],
        series: [{ name: "Score", values: [0.25, 0.75] }],
        theme: themeSpec,
      }),
    );
    expect(fracBarHtml).toContain("0.23");
    expect(fracBarHtml).toContain("0.45");
    expect(fracBarHtml).toContain("0.68");
    expect(fracBarHtml).toContain("0.9");

    // Fractional vertical column & line charts also keep precision (never collapse to 0/1)
    const fracColHtml = renderToStaticMarkup(
      React.createElement(PitchChart, {
        chartType: "col",
        categories: ["A", "B"],
        series: [{ name: "Ratio", values: [0.25, 0.75] }],
        theme: themeSpec,
      }),
    );
    expect(fracColHtml).toContain("0.23");
    expect(fracColHtml).toContain("0.68");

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
