import { describe, expect, it } from "vitest";
import {
  applyThemePatch, BLOCK_PRINT_THEME, compositeHexOverBg, computeSheetLayout, createDocument, createRichText,
  createSheet, createThemeCommand, createTopic, exportToXMind, getIllustrationCategories, getIllustrationLabel, getIllustrationSuggestions, getLocale, getSkeleton,
  getTemplate, getTemplateInfo, getThemePalette, getThemePaper, importFromXMind, importLoomindBackup, JOURNAL_THEME,
  illustrationFromEmoji, isSafeSvgContent, LayoutEngine, LocalImmerSyncAdapter, MindmapDocumentSchema, PALETTE_IDS, relativeLuminance, richTextToPlainText,
  safeParseMindmapDocument, searchIllustrations, serializeToSvg, setLocale, SKELETON_IDS, suggestIllustration, SUPPORTED_LOCALES,
  THEME_ILLUSTRATION_IDS, THEME_PRESETS, themeIllustrationSrc, validateDocumentInvariants,
} from "../src/index.js";
import { LoroSyncAdapter } from "../src/store/loro-adapter.js";

function illustratedMap() {
  const root = createTopic("root", "周末观星", {
    children: ["Coffee break", "林间露营", "流星雨", "Budget", "团队", "Reading list"].map((title, index) =>
      createTopic(`topic-${index}`, title, { children: [createTopic(`detail-${index}`, "Music")] })),
  });
  return createDocument([createSheet("first", "Weekend", root)], JOURNAL_THEME);
}

describe("shared illustration library", () => {
  it("offers one preset per skeleton and matches different subjects on one map, independent of color and order", () => {
    expect(THEME_PRESETS.map(theme => theme.skeletonId).sort()).toEqual([...SKELETON_IDS].sort());
    expect(THEME_PRESETS.filter(theme => getSkeleton(theme.skeletonId).illustrations)).toEqual([JOURNAL_THEME]);
    const doc = illustratedMap();
    const expected = ["coffee", "tent", "comet", "coins", "team", "book"];
    for (const paletteId of PALETTE_IDS) {
      const { nodes } = computeSheetLayout({ ...doc, theme: { ...doc.theme, paletteId } });
      expect(nodes.get("root")?.illustration).toBe("saturn");
      expect(expected.map((_, index) => nodes.get(`topic-${index}`)?.illustration)).toEqual(expected);
      expect(nodes.get("detail-0")?.illustration).toBeUndefined();
    }
    doc.sheets[0].rootTopic.children.reverse();
    const { nodes } = computeSheetLayout(doc);
    expect(expected.map((_, index) => nodes.get(`topic-${index}`)?.illustration)).toEqual(expected);
    expect(suggestIllustration(createTopic("title", "Workspace steam framework"))).toBe("sketchbook");
    expect(suggestIllustration(createTopic("title", "Workspace steam notebook"))).toBe("fluent-notebook");
    expect(suggestIllustration(createTopic("title", "TEAM: Q3"))).toBe("team");
    expect(JSON.stringify(doc)).not.toContain("illustrationId");
    expect(doc.assets).toEqual({});
  });

  it("illustrates existing training maps by content, not by a rotating branch position", () => {
    const titles = ["冬季四周体能训练", "每周课表", "四周有氧进阶", "全身力量动作", "冬季天气预案", "周末复盘与调档"];
    const topics = titles.map((title, index) => createTopic(`topic-${index}`, title));
    const [root, ...branches] = topics;
    root.children = branches;
    const original = createDocument([createSheet("training", "Training", root)]);
    const expected = ["fluent-person-lifting-weights", "calendar", "fluent-person-running", "fluent-flexed-biceps", "fluent-cloud-with-snow", "chart"];
    expect(computeSheetLayout(original).nodes.get(root.id)?.illustration).toBeUndefined();
    const doc = { ...original, theme: JOURNAL_THEME };
    for (const children of [branches, [...branches].reverse()]) {
      root.children = children;
      const { nodes } = computeSheetLayout(doc);
      expect(topics.map(topic => nodes.get(topic.id)?.illustration)).toEqual(expected);
    }
    expect(titles.map(title => searchIllustrations(title)[0])).toEqual(expected);
    const adapter = new LocalImmerSyncAdapter(doc);
    const target = { sheetId: "training", topicId: branches[1].id };
    adapter.applyCommand({ type: "topic/setIllustration", ...target, illustrationId: "fluent-running-shoe" });
    expect(computeSheetLayout(adapter.getDocument()).nodes.get(target.topicId)?.illustration).toBe("fluent-running-shoe");
    adapter.applyCommand({ type: "topic/setIllustration", ...target });
    expect(computeSheetLayout(adapter.getDocument()).nodes.get(target.topicId)?.illustration).toBe("fluent-person-running");
  });

  it("keeps neutral art for unknown subjects stable across reordering and ignores noisy emoji tags", () => {
    const topic = createTopic("branch", "QXZ 429");
    const art = suggestIllustration(topic, 0);
    expect(getIllustrationSuggestions(topic, 0)).toMatchObject({ suggested: art, isFallback: true });
    expect([1, 2, 3, 7, 12].map(index => suggestIllustration(topic, index))).toEqual(Array(5).fill(art));
    expect(["calendar", "coffee", "plane", "satchel", "camera", "sprout"]).not.toContain(art);
    for (const title of ["中心主题", "周末", "Workspace steam framework"]) {
      expect(suggestIllustration(createTopic("root", title))).toBe("sketchbook");
    }
  });

  it("offers alternatives from the branch and related subjects instead of a fixed featured shelf", () => {
    const cardio = createTopic("running", "四周有氧进阶", { children: [createTopic("details", "游泳"), createTopic("rest", "睡眠")] });
    const running = getIllustrationSuggestions(cardio, 3);
    expect(running.suggested).toBe("fluent-person-running");
    expect(running.isFallback).toBe(false);
    expect(running.related).toEqual(expect.arrayContaining(["fluent-running-shoe", "fluent-person-swimming", "fluent-person-in-bed"]));
    expect(new Set([running.suggested, ...running.related]).size).toBe(running.related.length + 1);
    const weather = getIllustrationSuggestions(createTopic("weather", "冬季天气预案"), 3);
    expect(weather.related).toContain("fluent-snowflake");
    expect(weather.related).not.toContain("fluent-running-shoe");
    expect(getIllustrationSuggestions(createTopic("dogs", "狗狗")).related).toContain("fluent-dog-face");
  });

  it("keeps incidental terms in training steps out of the suggested artwork", () => {
    const cardio = createTopic("running", "四周有氧进阶", {
      children: [createTopic("first", "第 1 周 · 找到节奏"), createTopic("last", "第 4 周 · 回顾调整")],
    });
    const { related } = getIllustrationSuggestions(cardio, 1);
    expect(related[0]).toBe("fluent-running-shoe");
    expect(related).not.toContain("fluent-long-drum");
    expect(related).not.toContain("chart");
    for (const term of ["节奏", "節奏"]) {
      expect(getIllustrationSuggestions(createTopic("step", term), 1).isFallback).toBe(true);
      expect(searchIllustrations(term)).toContain("fluent-long-drum");
    }
  });

  it.each([
    ["拍照计划", "camera"], ["学习计划", "book"], ["露营清单", "tent"], ["預算計畫", "coins"],
    ["Planning a trip", "plane"], ["Photography schedule", "camera"], ["計畫觀星", "saturn"], ["下周计划", "calendar"],
    ["人工智能学习计划", "fluent-robot"], ["AI学习计划", "fluent-robot"], ["基因研究", "fluent-dna"],
    ["数据安全", "fluent-shield"], ["篮球训练计划", "fluent-basketball"], ["足球比赛", "fluent-soccer-ball"],
    ["Supply chain review", "fluent-delivery-truck"], ["サッカー", "fluent-soccer-ball"], ["농구", "fluent-basketball"],
    ["🏃🏽 晨间计划", "fluent-person-running"], ["Mental health", "fluent-brain"], ["医学课程", "fluent-stethoscope"],
    ["用户体验设计", "fluent-speech-balloon"], ["市场营销策略", "fluent-megaphone"], ["教師培訓", "fluent-school"],
    ["👩🏽‍🔬 科学课", "fluent-scientist"], ["Climate change", "fluent-thermometer"], ["猫咪成长日记", "fluent-cat"],
    ["心肺耐力", "fluent-person-running"], ["Cardio progression", "fluent-person-running"], ["力量訓練", "fluent-person-lifting-weights"],
    ["每週課表", "calendar"], ["Winter weather forecast", "fluent-cloud-with-snow"], ["Weekly retrospective", "chart"],
    ["拳击入门计划", "fluent-boxing-glove"], ["硬拉动作要点", "fluent-person-lifting-weights"], ["手工意面制作计划", "fluent-spaghetti"],
    ["Snorkeling essentials", "fluent-diving-mask"], ["晨间瑜伽计划", "fluent-person-in-lotus-position"],
  ])("prioritizes the subject over generic planning terms in %s", (title, expected) => {
    expect(suggestIllustration(createTopic("title", title))).toBe(expected);
    expect(searchIllustrations(title)[0]).toBe(expected);
  });

  it("finds art by partial names and multilingual synonyms without duplicates or unrelated defaults", () => {
    expect(searchIllustrations("  ")).toEqual(THEME_ILLUSTRATION_IDS);
    const photos = searchIllustrations("ＰＨＯＴＯ");
    expect(photos[0]).toBe("camera");
    expect(photos).toContain("fluent-camera-with-flash");
    expect(new Set(photos).size).toBe(photos.length);
    expect(searchIllustrations("摄影")[0]).toBe("camera");
    expect(searchIllustrations("AI")).toEqual(["fluent-robot"]);
    expect(searchIllustrations("🧬")).toEqual(["fluent-dna"]);
    expect(searchIllustrations("🤖", "food-drink")).toEqual([]);
    expect(searchIllustrations("⚠️")).toEqual(["fluent-warning"]);
    expect(searchIllustrations("FAQ")[0]).toBe("fluent-red-question-mark");
    expect(searchIllustrations("star")).toContain("constellation");
    expect(searchIllustrations("not-a-match")).toEqual([]);
  });

  it("indexes a single localized collection without duplicate variants or untrusted emoji IDs", () => {
    const ids = getIllustrationCategories("zh").flatMap(group => searchIllustrations("", group.id));
    expect(ids.length).toBeGreaterThan(1000);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(ids)).toEqual(new Set(THEME_ILLUSTRATION_IDS));
    expect(getIllustrationLabel("fluent-robot", "zh")).toBe("机器人");
    expect(getIllustrationLabel("fluent-dna", "en")).toBe("DNA");
    expect(illustrationFromEmoji("🚀")).toBe("rocket");
    expect(illustrationFromEmoji("🛡")).toBe(illustrationFromEmoji("🛡️"));
    expect(illustrationFromEmoji("👨🏾‍⚕️")).toBe("fluent-health-worker");
    expect(illustrationFromEmoji("🏃🏻‍♀️")).toBe("fluent-person-running");
    expect(illustrationFromEmoji("👩‍🏫")).toBe("fluent-school");
    expect(illustrationFromEmoji("🧑‍🎓")).toBe("fluent-graduation-cap");
    expect(illustrationFromEmoji("😺")).toBe("fluent-cat-face");
    expect(illustrationFromEmoji("🐱")).toBe("fluent-cat-face");
    for (const input of ["🤖🤖", "fluent-robot", "__proto__", "toString", "https://example.com", "<svg>", 32]) {
      expect(illustrationFromEmoji(input)).toBeUndefined();
    }
  });

  it("resolves ambiguous titles using a semantic cue, subtitle, labels or agreement among children", () => {
    expect(suggestIllustration(createTopic("root", "核心机制", { illustrationHint: "fluent-dna" }))).toBe("fluent-dna");
    expect(suggestIllustration(createTopic("root", "人工智能与医疗", { illustrationHint: "fluent-stethoscope" }))).toBe("fluent-stethoscope");
    expect(suggestIllustration(createTopic("root", "篮球训练计划", { illustrationHint: "coffee" }))).toBe("fluent-basketball");
    expect(suggestIllustration(createTopic("root", "早餐", { illustrationHint: "fluent-waffle" }))).toBe("fluent-waffle");
    expect(suggestIllustration(createTopic("root", "下周计划", { subtitle: "神经科学" }))).toBe("fluent-brain");
    expect(suggestIllustration(createTopic("root", "学习计划", { labels: ["化学"] }))).toBe("fluent-test-tube");
    const root = createTopic("root", "核心机制", { children: [createTopic("first", "基因"), createTopic("second", "遗传")] });
    const adapter = new LocalImmerSyncAdapter(createDocument([createSheet("sheet", "Test", root)], JOURNAL_THEME));
    const engine = new LayoutEngine();
    expect(engine.compute(adapter.getDocument()).nodes.get("root")?.illustration).toBe("fluent-dna");
    adapter.applyCommand({ type: "topic/setTitle", sheetId: "sheet", topicId: "second", title: createRichText("足球") });
    const changed = engine.compute(adapter.getDocument(), "sheet", { dirtyTopicIds: new Set(["second"]) });
    expect(changed.nodes).toEqual(computeSheetLayout(adapter.getDocument()).nodes);
    expect(changed.nodes.get("root")?.illustration).toBe("sketchbook");
  });

  it("keeps generation hints separate from user choices, including during rename, undo and persistence", () => {
    const root = createTopic("root", "核心机制", { illustrationHint: "fluent-dna", illustrationId: "fluent-brain" });
    const doc = createDocument([createSheet("first", "Test", root)], JOURNAL_THEME);
    expect(MindmapDocumentSchema.parse(doc)).toEqual(doc);
    expect(safeParseMindmapDocument(doc)).toEqual({ success: true, data: doc });
    expect(importLoomindBackup(JSON.stringify(doc))).toEqual(doc);
    expect(importFromXMind(exportToXMind(doc)).sheets[0].rootTopic).toMatchObject(root);
    for (const adapter of [new LocalImmerSyncAdapter(doc), new LoroSyncAdapter(doc)]) {
      const target = { sheetId: "first", topicId: "root" };
      const art = () => computeSheetLayout(adapter.getDocument()).nodes.get("root")?.illustration;
      expect(art()).toBe("fluent-brain");
      adapter.applyCommand({ type: "topic/setIllustration", ...target, illustrationId: "none" });
      expect(art()).toBeUndefined();
      adapter.applyCommand({ type: "topic/setIllustration", ...target });
      expect(art()).toBe("fluent-dna");
      adapter.applyCommand({ type: "topic/setTitle", ...target, title: createRichText("篮球") });
      expect(adapter.getDocument().sheets[0].rootTopic.illustrationHint).toBeUndefined();
      expect(art()).toBe("fluent-basketball");
      adapter.undo();
      expect(art()).toBe("fluent-dna");
      if (adapter instanceof LoroSyncAdapter) {
        expect(LoroSyncAdapter.fromSnapshot(adapter.exportSnapshot()).getDocument()).toEqual(adapter.getDocument());
      }
    }
    for (const invalid of ["none", "fluent-unknown", "<svg />", "🧬"]) {
      const input = { ...doc, sheets: [{ ...doc.sheets[0], rootTopic: { ...root, illustrationHint: invalid } }] };
      expect(safeParseMindmapDocument(input).success).toBe(false);
      expect(MindmapDocumentSchema.safeParse(input).success).toBe(false);
    }
  });

  it("embeds static local vectors with one attribution and no remote image dependency", () => {
    const root = createTopic("root", "AI", { children: [createTopic("child", "基因"), createTopic("child2", "遗传")] });
    const doc = createDocument([createSheet("first", "Test", root)], JOURNAL_THEME);
    const svg = serializeToSvg(doc);
    expect(svg.match(/<metadata>/g)).toHaveLength(1);
    expect(svg).toContain("Fluent Emoji Flat");
    expect(svg.match(/<defs><g id="theme-art-/g)).toHaveLength(2);
    expect(svg.match(/<use href="#theme-art-/g)).toHaveLength(3);
    expect(svg).not.toContain("<image");
    expect(doc.assets).toEqual({});
  });

  it("generates localized examples using automatic art, not template-specific overrides", () => {
    const original = getLocale();
    try {
      for (const locale of SUPPORTED_LOCALES) {
        setLocale(locale);
        for (const id of ["trail-notes", "night-sky", "poster-workshop"]) {
          const doc = getTemplate(id).create();
          const root = doc.sheets[0].rootTopic;
          expect(richTextToPlainText(root.title)).toBe(getTemplateInfo(id, locale).name);
          expect(validateDocumentInvariants(doc)).toEqual([]);
          expect(safeParseMindmapDocument(doc)).toEqual({ success: true, data: doc });
          expect(JSON.stringify(doc)).not.toContain("illustrationId");
          if (id === "poster-workshop") {
            expect(doc.theme).toEqual(BLOCK_PRINT_THEME);
            continue;
          }
          expect(doc.theme.skeletonId).toBe(JOURNAL_THEME.skeletonId);
          const { nodes } = computeSheetLayout(doc);
          expect([root, ...root.children].map(topic => nodes.get(topic.id)?.illustration), `${locale}:${id}`).toEqual(id === "trail-notes"
            ? ["summit", "compass", "tent", "canoe", "meadow", "binoculars", "cabin"]
            : ["saturn", "checklist", "moon", "satellite", "comet", "telescope", "constellation"]);
        }
        for (const id of THEME_ILLUSTRATION_IDS) expect(getIllustrationLabel(id, locale).trim()).not.toBe("");
      }
    } finally {
      setLocale(original);
    }
  });

  it("updates art on rename, pins or hides by topic, and invalidates incremental layout when returning to automatic", () => {
    const adapter = new LocalImmerSyncAdapter(illustratedMap());
    const engine = new LayoutEngine();
    const target = { sheetId: "first", topicId: "topic-0" };
    const current = () => {
      const doc = adapter.getDocument();
      const result = engine.compute(doc, "first", { dirtyTopicIds: new Set([target.topicId]) });
      expect(result.nodes).toEqual(computeSheetLayout(doc).nodes);
      return result.nodes.get(target.topicId)!;
    };
    expect(current().illustration).toBe("coffee");
    adapter.applyCommand({ type: "topic/setTitle", ...target, title: createRichText("观鸟") });
    expect(current().illustration).toBe("binoculars");
    adapter.applyCommand({ type: "topic/setIllustration", ...target, illustrationId: "saturn" });
    const pinned = current();
    expect(pinned.illustration).toBe("saturn");
    adapter.applyCommand({ type: "topic/setTitle", ...target, title: createRichText("Project launch") });
    expect(current().illustration).toBe("saturn");
    adapter.applyCommand({ type: "topic/setIllustration", ...target, illustrationId: "none" });
    expect(current().illustration).toBeUndefined();
    expect(current().box.height).toBeLessThan(pinned.box.height);
    adapter.applyCommand({ type: "topic/setIllustration", ...target });
    expect(current().illustration).toBe("rocket");
    expect(adapter.getDocument().sheets[0].rootTopic.children[0]).not.toHaveProperty("illustrationId");
  });

  it("keeps local art choices through validation, backups and XMind, with user media taking priority", () => {
    const doc = illustratedMap();
    const root = doc.sheets[0].rootTopic;
    root.illustrationId = "bulb";
    root.children[0].illustrationId = "none";
    root.children[1].illustrationId = "saturn";
    const parsed = safeParseMindmapDocument({ ...doc, sheets: [{ ...doc.sheets[0], rootTopic: { ...root, ignored: true } }] });
    expect(parsed).toEqual({ success: true, data: doc });
    expect(MindmapDocumentSchema.parse(doc)).toEqual(doc);
    expect(importLoomindBackup(JSON.stringify(doc))).toEqual(doc);
    const reopened = importFromXMind(exportToXMind(doc));
    const savedRoot = reopened.sheets[0].rootTopic;
    expect([savedRoot.illustrationId, ...savedRoot.children.slice(0, 2).map(child => child.illustrationId)])
      .toEqual(["bulb", "none", "saturn"]);
    root.stickerId = "smile";
    root.children[1].image = { resourceId: "photo", width: 64, height: 50, pos: "top" };
    const { nodes } = computeSheetLayout(doc);
    expect(nodes.get("root")?.illustration).toBeUndefined();
    expect(nodes.get("topic-1")?.illustration).toBeUndefined();
    const invalid = { ...doc, sheets: [{ ...doc.sheets[0], rootTopic: { ...root, illustrationId: "unknown" } }] };
    expect(safeParseMindmapDocument(invalid).success).toBe(false);
    expect(MindmapDocumentSchema.safeParse(invalid).success).toBe(false);
  });

  it("scales the same drawing by role and keeps backgrounds out of transparent SVGs", () => {
    const doc = illustratedMap();
    const root = doc.sheets[0].rootTopic;
    root.illustrationId = "coffee";
    for (const id of THEME_ILLUSTRATION_IDS) {
      expect(decodeURIComponent(themeIllustrationSrc(id, true))).toContain('height="100"');
      const source = decodeURIComponent(themeIllustrationSrc(id, false));
      expect(source).toContain('height="50"');
      expect(isSafeSvgContent(source.slice(source.indexOf("<svg"))), id).toBe(true);
    }
    for (const paletteId of ["alpine-mist", "deep-space"] as const) {
      const theme = { ...doc.theme, paletteId };
      const opaque = serializeToSvg({ ...doc, theme });
      expect(opaque).toContain('id="theme-paper"');
      expect(opaque).toContain('transform="scale(2)"');
      expect(opaque.match(/<defs><g id="theme-art-/g)).toHaveLength(7);
      expect(serializeToSvg({ ...doc, theme }, { transparentBg: true })).not.toContain("theme-paper");
      expect(getThemePaper({ ...theme, canvasColor: "#111111FF" })).toBeUndefined();
      expect(serializeToSvg({ ...doc, theme: { ...theme, showIllustrations: false } })).not.toMatch(/theme-art-|theme-paper/);
    }
  });
});

describe("theme scope and legibility", () => {
  it("keeps automatic text legible across all skeleton and palette combinations without rewriting explicit colors", () => {
    const doc = illustratedMap();
    for (const skeletonId of SKELETON_IDS) {
      for (const paletteId of PALETTE_IDS) {
        const theme = { ...doc.theme, skeletonId, paletteId };
        const { canvasBg } = getThemePalette(theme);
        for (const node of computeSheetLayout({ ...doc, theme }).nodes.values()) {
          const background = relativeLuminance(compositeHexOverBg(node.fillColor, canvasBg));
          const ink = relativeLuminance(node.textColor);
          const ratio = (Math.max(ink, background) + 0.05) / (Math.min(ink, background) + 0.05);
          expect(ratio, `${skeletonId}/${paletteId}/${node.id}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
    doc.sheets[0].rootTopic.style = { textColor: "#FAFAFAFF" };
    expect(computeSheetLayout(doc).nodes.get("root")?.textColor).toBe("#FAFAFAFF");
  });

  it("replaces only the requested theme axis, including overrides inherited from the document", () => {
    const theme = { ...JOURNAL_THEME, canvasColor: "#112233FF", branchColors: ["#AABBCCFF"], topicStyles: { mainTopic: { fontSize: 24 } } };
    expect(applyThemePatch(theme, { handdrawn: true })).toEqual({ ...theme, handdrawn: true });
    expect(applyThemePatch(theme, { paletteId: "deep-space" })).toEqual({ ...JOURNAL_THEME, paletteId: "deep-space", topicStyles: theme.topicStyles });
    expect(applyThemePatch(theme, { skeletonId: "classic-cards" })).toEqual({ ...theme, skeletonId: "classic-cards", topicStyles: undefined });
    const doc = createDocument([createSheet("first", "First", undefined, { theme: BLOCK_PRINT_THEME })], theme);
    expect(serializeToSvg(doc)).toEqual(serializeToSvg({ ...doc, theme: BLOCK_PRINT_THEME }));
  });

  it("changes one inheriting sheet by default and all sheets in a single reversible operation when requested", () => {
    const doc = createDocument([
      createSheet("first", "First"), createSheet("other", "Other"),
      createSheet("custom", "Custom", undefined, { theme: { ...BLOCK_PRINT_THEME, canvasColor: "#112233FF" } }),
    ]);
    for (const adapter of [new LocalImmerSyncAdapter(doc), new LoroSyncAdapter(doc)]) {
      const initial = adapter.getDocument();
      adapter.applyCommand(createThemeCommand(initial, "first", JOURNAL_THEME));
      const single = adapter.getDocument();
      expect(single.theme).toEqual(initial.theme);
      expect(single.sheets[0].theme).toEqual(JOURNAL_THEME);
      expect(single.sheets.slice(1)).toEqual(initial.sheets.slice(1));
      const all = createThemeCommand(single, "first", { ...JOURNAL_THEME, paletteId: "deep-space" }, "all");
      expect(adapter.applyCommand({ type: "batch", commands: [all,
        { type: "topic/setIllustration", sheetId: "first", topicId: "first-root", illustrationId: "moon" },
        { type: "topic/setIllustration", sheetId: "first", topicId: "first-b1", illustrationId: "none" },
      ] })).toBeUndefined();
      const after = adapter.getDocument();
      for (const sheet of after.sheets) expect(applyThemePatch(after.theme, sheet.theme)).toEqual({ ...JOURNAL_THEME, paletteId: "deep-space" });
      expect(after.sheets[0].rootTopic.illustrationId).toBe("moon");
      expect(after.sheets[1].rootTopic.illustrationId).toBeUndefined();
      expect(after.sheets[2].rootTopic).toEqual(initial.sheets[2].rootTopic);
      adapter.undo();
      expect(adapter.getDocument()).toEqual(single);
      adapter.redo();
      expect(adapter.getDocument()).toEqual(after);
      if (adapter instanceof LoroSyncAdapter) expect(LoroSyncAdapter.fromSnapshot(adapter.exportSnapshot()).getDocument()).toEqual(after);
    }
  });
});
