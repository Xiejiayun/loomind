import { describe, expect, it, vi } from "vitest";
import { SUPPORTED_LOCALES } from "@mindmap/core/i18n";
import {
  getWebMessages,
  isWebLocaleLoaded,
  loadWebLocale,
  subscribeWebLocaleMessages,
} from "../src/i18n.js";

describe("web multi-language i18n", () => {
  it("keeps zh and en synchronous and falls back to en before lazy locales load", async () => {
    expect(isWebLocaleLoaded("zh")).toBe(true);
    expect(isWebLocaleLoaded("en")).toBe(true);
    expect(getWebMessages("zh").landing.heroTitleLine1).not.toBe(getWebMessages("en").landing.heroTitleLine1);

    // Before awaiting a lazy locale, synchronous lookup falls back cleanly to English without throwing.
    const notified = vi.fn();
    const unsub = subscribeWebLocaleMessages(notified);
    try {
      const beforeJa = getWebMessages("ja");
      expect(beforeJa.common.loadingApp.length).toBeGreaterThan(0);

      const loadedJa = await loadWebLocale("ja");
      expect(isWebLocaleLoaded("ja")).toBe(true);
      expect(loadedJa.landing.heroTitleLine1).not.toBe(getWebMessages("en").landing.heroTitleLine1);
      expect(getWebMessages("ja")).toBe(loadedJa);
      expect(notified).toHaveBeenCalled();
    } finally {
      unsub();
    }
  });

  it("provides complete landing and app translations for every supported locale once loaded", async () => {
    const seenHeroLines = new Set<string>();

    for (const locale of SUPPORTED_LOCALES) {
      const m = await loadWebLocale(locale);
      expect(getWebMessages(locale)).toBe(m);
      expect(m.common.loadingApp.length, `${locale}.common.loadingApp`).toBeGreaterThan(0);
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
      expect(m.errorBoundary.title.length, `${locale}.errorBoundary.title`).toBeGreaterThan(0);
      expect(m.workspace.navMcp.length, `${locale}.workspace.navMcp`).toBeGreaterThan(0);
      for (const [key, label] of Object.entries(m.accountSettings)) {
        expect(label.trim().length, `${locale}.accountSettings.${key}`).toBeGreaterThan(0);
      }
      expect(m.workspace.renameSpace.length, `${locale}.workspace.renameSpace`).toBeGreaterThan(0);
      expect(m.workspace.renameSpaceAria("Product"), `${locale}.workspace.renameSpaceAria`).toContain("Product");
      expect(m.mapList.renameSpace.length, `${locale}.mapList.renameSpace`).toBeGreaterThan(0);
      expect(m.renameSpaceDialog.title.length, `${locale}.renameSpaceDialog.title`).toBeGreaterThan(0);
      expect(m.renameSpaceDialog.desc.length, `${locale}.renameSpaceDialog.desc`).toBeGreaterThan(0);
      expect(m.renameSpaceDialog.nameLabel.length, `${locale}.renameSpaceDialog.nameLabel`).toBeGreaterThan(0);
      expect(m.renameSpaceDialog.saving.length, `${locale}.renameSpaceDialog.saving`).toBeGreaterThan(0);
      expect(m.renameSpaceDialog.submit.length, `${locale}.renameSpaceDialog.submit`).toBeGreaterThan(0);
      expect(m.renameSpaceDialog.failed.length, `${locale}.renameSpaceDialog.failed`).toBeGreaterThan(0);
      expect(m.home.importFile.length, `${locale}.home.importFile`).toBeGreaterThan(0);
      expect(m.home.templates.length, `${locale}.home.templates`).toBeGreaterThan(0);
      expect(m.cmdk.importFile.length, `${locale}.cmdk.importFile`).toBeGreaterThan(0);
      expect(m.cmdk.browseTemplates.length, `${locale}.cmdk.browseTemplates`).toBeGreaterThan(0);
      expect(m.mcpDialog.title.length, `${locale}.mcpDialog.title`).toBeGreaterThan(0);
      expect(m.mcpDialog.httpTab.length, `${locale}.mcpDialog.httpTab`).toBeGreaterThan(0);
      expect(m.mcpDialog.stdioTab.length, `${locale}.mcpDialog.stdioTab`).toBeGreaterThan(0);
      expect(m.planDialog.title.length, `${locale}.planDialog.title`).toBeGreaterThan(0);
      expect(m.planDialog.upgradeProBtn.length, `${locale}.planDialog.upgradeProBtn`).toBeGreaterThan(0);
      expect(m.planDialog.manageBillingBtn.length, `${locale}.planDialog.manageBillingBtn`).toBeGreaterThan(0);
      expect(m.landing.sandboxCta.length, `${locale}.landing.sandboxCta`).toBeGreaterThan(0);
      expect(m.sandbox.badge.length, `${locale}.sandbox.badge`).toBeGreaterThan(0);
      expect(m.sandbox.saveToCloudBtn.length, `${locale}.sandbox.saveToCloudBtn`).toBeGreaterThan(0);
      expect(m.legal.termsTitle.length, `${locale}.legal.termsTitle`).toBeGreaterThan(0);
      expect(m.legal.privacyTitle.length, `${locale}.legal.privacyTitle`).toBeGreaterThan(0);
      expect(m.deleteAccountDialog.title.length, `${locale}.deleteAccountDialog.title`).toBeGreaterThan(0);
      expect(m.deleteAccountDialog.confirmLabel("user@example.com")).toContain("user@example.com");
      expect(m.shareDialog.directSentInAppOnly("peer@example.com")).toContain("peer@example.com");
      expect(m.cmdk.switchToLang("日本語"), `${locale}.cmdk.switchToLang`).toContain("日本語");
      expect(m.cmdk.knowledgeMatches(3), `${locale}.cmdk.knowledgeMatches`).toContain("3");
      expect(m.cmdk.recentScope(61, 501)).toContain("61");
      expect(m.cmdk.recentScope(61, 501)).toContain("501");
      expect(m.cmdk.indexScope(51, 501)).toContain("51");
      expect(m.cmdk.indexScope(51, 501)).toContain("501");
      expect(m.editorWorkspace.backlinksScope(201)).toContain("201");

      seenHeroLines.add(`${m.landing.heroTitleLine1}${m.landing.heroTitleLine2}`);
    }

    // Every locale should have its own localized hero headline.
    expect(seenHeroLines.size).toBe(SUPPORTED_LOCALES.length);
  });
});
