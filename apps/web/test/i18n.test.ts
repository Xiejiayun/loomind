import { describe, expect, it } from "vitest";
import { SUPPORTED_LOCALES } from "@mindmap/core/i18n";
import { getWebMessages } from "../src/i18n.js";

describe("web multi-language i18n", () => {
  it("provides complete landing and app translations for every supported locale", () => {
    const seenHeroLines = new Set<string>();

    for (const locale of SUPPORTED_LOCALES) {
      const m = getWebMessages(locale);
      expect(m.meta.homeTitle.length, `${locale}.meta.homeTitle`).toBeGreaterThan(0);
      expect(m.common.langToggleLabel.length, `${locale}.common.langToggleLabel`).toBeGreaterThan(0);
      expect(m.common.languageMenuTitle.length, `${locale}.common.languageMenuTitle`).toBeGreaterThan(0);
      expect(m.landing.workspaceCta.length, `${locale}.landing.workspaceCta`).toBeGreaterThan(0);
      expect(m.landing.heroTitleLine1.length, `${locale}.landing.heroTitleLine1`).toBeGreaterThan(0);
      expect(m.landing.heroTitleLine2.length, `${locale}.landing.heroTitleLine2`).toBeGreaterThan(0);
      expect(m.landing.features.length, `${locale}.landing.features`).toBe(3);
      expect(m.landing.showcase.tabs.length, `${locale}.landing.showcase.tabs`).toBe(3);
      expect(m.landing.showcase.weave.ideas.length, `${locale}.landing.showcase.weave.ideas`).toBe(8);
      expect(m.landing.showcase.dialogue.branches.length, `${locale}.landing.showcase.dialogue.branches`).toBe(3);
      expect(m.landing.showcase.morph.layouts.length, `${locale}.landing.showcase.morph.layouts`).toBe(4);
      expect(m.landing.showcase.morph.branches.length, `${locale}.landing.showcase.morph.branches`).toBe(4);
      expect(m.login.continueWithGoogle.length, `${locale}.login.continueWithGoogle`).toBeGreaterThan(0);
      expect(m.mcpDialog.title.length, `${locale}.mcpDialog.title`).toBeGreaterThan(0);
      expect(m.planDialog.title.length, `${locale}.planDialog.title`).toBeGreaterThan(0);
      expect(m.cmdk.switchToLang("日本語"), `${locale}.cmdk.switchToLang`).toContain("日本語");
      expect(m.cmdk.knowledgeMatches(3), `${locale}.cmdk.knowledgeMatches`).toContain("3");

      seenHeroLines.add(`${m.landing.heroTitleLine1}${m.landing.heroTitleLine2}`);
    }

    // Every locale should have its own localized hero headline.
    expect(seenHeroLines.size).toBe(SUPPORTED_LOCALES.length);
  });
});
