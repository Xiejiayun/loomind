import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getIntlLocale,
  getLocale,
  getLocaleMeta,
  getPaletteLabel,
  getSkeleton,
  getSkeletonInfo,
  getTemplate,
  getTemplateInfo,
  isChineseLocale,
  isSupportedLocale,
  LOCALE_LIST,
  normalizeLocale,
  PALETTE_LIST,
  richTextToPlainText,
  setLocale,
  SKELETON_LIST,
  subscribeLocale,
  SUPPORTED_LOCALES,
  TEMPLATES,
  toggleLocale,
} from "../src/index.js";

describe("@loomind/core i18n", () => {
  afterEach(() => {
    setLocale("zh");
  });

  it("switches across all supported locales, toggles cleanly, and notifies subscribers", () => {
    const listener = vi.fn();
    const unsub = subscribeLocale(listener);

    expect(getLocale()).toBe("zh");
    expect(getIntlLocale()).toBe("zh-CN");

    expect(toggleLocale()).toBe("en");
    expect(getLocale()).toBe("en");
    expect(getIntlLocale()).toBe("en-US");
    expect(listener).toHaveBeenCalledTimes(1);

    setLocale("en");
    expect(listener).toHaveBeenCalledTimes(1);

    setLocale("ja");
    expect(getLocale()).toBe("ja");
    expect(getIntlLocale()).toBe("ja-JP");
    expect(getLocaleMeta("ja").nativeName).toBe("日本語");
    expect(listener).toHaveBeenCalledTimes(2);

    setLocale("zh-TW");
    expect(getLocale()).toBe("zh-TW");
    expect(getIntlLocale()).toBe("zh-TW");
    expect(isChineseLocale("zh-TW")).toBe(true);
    expect(isChineseLocale("zh")).toBe(true);
    expect(isChineseLocale("ja")).toBe(false);

    unsub();
    setLocale("ko");
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it("normalizes common BCP-47 tags into supported locales", () => {
    expect(SUPPORTED_LOCALES.length).toBeGreaterThanOrEqual(10);
    expect(LOCALE_LIST.length).toBe(SUPPORTED_LOCALES.length);
    for (const loc of SUPPORTED_LOCALES) {
      expect(isSupportedLocale(loc)).toBe(true);
      const meta = getLocaleMeta(loc);
      expect(meta.nativeName.length).toBeGreaterThan(0);
      expect(meta.shortLabel.length).toBeGreaterThan(0);
      expect(meta.htmlLang.length).toBeGreaterThan(0);
      expect(meta.intlLocale.length).toBeGreaterThan(0);
    }

    expect(normalizeLocale("zh-CN")).toBe("zh");
    expect(normalizeLocale("zh-Hans-SG")).toBe("zh");
    expect(normalizeLocale("zh-TW")).toBe("zh-TW");
    expect(normalizeLocale("zh-HK")).toBe("zh-TW");
    expect(normalizeLocale("zh-Hant-MO")).toBe("zh-TW");
    expect(normalizeLocale("en-GB")).toBe("en");
    expect(normalizeLocale("ja-JP")).toBe("ja");
    expect(normalizeLocale("ko-KR")).toBe("ko");
    expect(normalizeLocale("es-MX")).toBe("es");
    expect(normalizeLocale("fr-CA")).toBe("fr");
    expect(normalizeLocale("de-AT")).toBe("de");
    expect(normalizeLocale("pt_BR")).toBe("pt");
    expect(normalizeLocale("ru-RU")).toBe("ru");
    expect(normalizeLocale("it-IT")).toBe("en");
    expect(normalizeLocale(undefined)).toBe("en");
  });

  it("shows the new illustration style name and keeps the old name as a localized search term", () => {
    const id = "illustrated-journal";
    expect(getSkeleton(id).name).toBe(getSkeletonInfo(id, "zh").name);
    expect(getSkeletonInfo(id, "zh")).toMatchObject({ name: "轻彩插画", keywords: ["插画手账"] });
    expect(getSkeletonInfo(id, "zh-TW")).toMatchObject({ name: "輕彩插畫", keywords: ["插畫手帳"] });
    expect(getSkeletonInfo(id, "en")).toMatchObject({ name: "Soft Illustration", keywords: ["Illustrated Journal"] });
  });

  it("creates the organic starter in the active locale without changing its topic identities", () => {
    const template = getTemplate("blank-organic");
    const titles = {
      zh: "中心主题", "zh-TW": "中心主題", en: "Central Topic", ja: "中心トピック", ko: "중심 주제",
      es: "Tema central", fr: "Sujet central", de: "Zentrales Thema", pt: "Tema central", ru: "Центральная тема",
    };
    for (const locale of SUPPORTED_LOCALES) {
      setLocale(locale);
      const sheet = template.create().sheets[0];
      expect(sheet.title).toBe(titles[locale]);
      expect(richTextToPlainText(sheet.rootTopic.title)).toBe(sheet.title);
      const topics = sheet.rootTopic.children.flatMap(branch => [branch, ...branch.children]);
      expect(topics.map(topic => topic.id)).toEqual(["b1", "b1-1", "b1-2", "b2", "b2-1", "b2-2", "b3", "b3-1", "b3-2", "b4"]);
      const labels = topics.map(topic => richTextToPlainText(topic.title));
      expect(labels.every(label => label.trim().length > 0)).toBe(true);
      if (!getLocaleMeta(locale).cjkScript) expect(labels.join(" ")).not.toMatch(/\p{Script=Han}/u);
    }
  });

  it("provides localized metadata for all palettes, skeletons, and templates across all locales", () => {
    for (const locale of SUPPORTED_LOCALES) {
      for (const pal of PALETTE_LIST) {
        const label = getPaletteLabel(pal.id, locale);
        expect(label.length).toBeGreaterThan(0);
      }

      for (const sk of SKELETON_LIST) {
        const info = getSkeletonInfo(sk.id, locale);
        expect(info.name.length).toBeGreaterThan(0);
        expect(info.description.length).toBeGreaterThan(0);
      }

      for (const tpl of TEMPLATES) {
        const info = getTemplateInfo(tpl.id, locale);
        expect(info.name.length).toBeGreaterThan(0);
        expect(info.description.length).toBeGreaterThan(0);
      }
    }

    // Distinct translations between zh, en, and ja
    expect(getPaletteLabel("workspace", "zh")).not.toBe(getPaletteLabel("workspace", "en"));
    expect(getPaletteLabel("workspace", "ja")).not.toBe(getPaletteLabel("workspace", "en"));
    expect(getSkeletonInfo("xmind-organic", "zh").name).not.toBe(getSkeletonInfo("xmind-organic", "en").name);
    expect(getTemplateInfo("quarterly-okr", "zh").name).not.toBe(getTemplateInfo("quarterly-okr", "en").name);
  });
});
