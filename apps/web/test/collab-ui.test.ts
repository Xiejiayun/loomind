import { describe, expect, it } from "vitest";
import { SUPPORTED_LOCALES } from "@mindmap/core/i18n";
import {
  applyMentionSelection,
  filterMentionCandidates,
  findActiveMention,
  notificationTargetPath,
  resolveAuthorLabel,
  type MentionMemberLike,
} from "../src/collab-ui-helpers.js";
import { loadWebLocale } from "../src/i18n.js";

const MEMBERS: MentionMemberLike[] = [
  { subject: "u1", email: "alice@example.com", role: "owner" },
  { subject: "u2", email: "bob.chen@example.com", role: "editor" },
  { subject: "u3", email: "carol@team.io", role: "viewer" },
  { subject: "u4", email: null, role: "viewer" },
];

describe("collaboration UI helpers", () => {
  it("parses active @mention tokens, filters collaborator directory, and applies selection cleanly", () => {
    expect(findActiveMention("Please check @bo", 16)).toEqual({ start: 13, end: 16, query: "bo" });
    expect(findActiveMention("@alice", 6)).toEqual({ start: 0, end: 6, query: "alice" });
    expect(findActiveMention("email@domain.com", 16)).toBeNull();
    expect(findActiveMention("Hello @", 7)).toEqual({ start: 6, end: 7, query: "" });

    const matches = filterMentionCandidates(MEMBERS, "bo");
    expect(matches.map((m) => m.email)).toEqual(["bob.chen@example.com"]);
    expect(filterMentionCandidates(MEMBERS, "").map((m) => m.email)).toEqual([
      "alice@example.com",
      "bob.chen@example.com",
      "carol@team.io",
    ]);

    const mention = findActiveMention("Ping @bo before release", 8)!;
    const applied = applyMentionSelection("Ping @bo before release", mention, "bob.chen@example.com");
    expect(applied.text).toBe("Ping @bob.chen@example.com  before release");
    expect(applied.caret).toBe("Ping @bob.chen@example.com ".length);
  });

  it("builds deep-link notification jump URLs with topic and review thread parameters", () => {
    expect(notificationTargetPath({ mapId: "map-1", topicId: "topic/42", threadId: 9 })).toBe(
      "/app/mindmaps/map-1?topic=topic%2F42&review=9",
    );
    expect(notificationTargetPath({ mapId: "map-1", threadId: 3 })).toBe("/app/mindmaps/map-1?review=3");
    expect(notificationTargetPath({ mapId: "map-1" })).toBe("/app/mindmaps/map-1");
    expect(notificationTargetPath({})).toBeNull();
  });

  it("resolves human-readable version history author emails with graceful legacy fallback", () => {
    expect(resolveAuthorLabel({ savedByEmail: "alice@example.com", savedBy: "sub-123" }, "Earlier snapshot")).toBe(
      "alice@example.com",
    );
    expect(resolveAuthorLabel({ savedByEmail: null, savedBy: "legacy@example.com" }, "Earlier snapshot")).toBe(
      "legacy@example.com",
    );
    expect(resolveAuthorLabel({ savedByEmail: null, savedBy: "google-oauth2|10928374" }, "Earlier snapshot")).toBe(
      "Earlier snapshot",
    );
  });

  it("exposes complete collaboration i18n keys across all 10 locales", async () => {
    for (const locale of SUPPORTED_LOCALES) {
      const m = await loadWebLocale(locale);
      expect(m.workspace.navNotifications.length, `${locale}.workspace.navNotifications`).toBeGreaterThan(0);
      expect(m.editorWorkspace.presentStart.length, `${locale}.editorWorkspace.presentStart`).toBeGreaterThan(0);
      expect(m.editorWorkspace.followPeer("Lin"), `${locale}.editorWorkspace.followPeer`).toContain("Lin");
      expect(m.editorWorkspace.permissionDowngradedTitle.length, `${locale}.permissionDowngradedTitle`).toBeGreaterThan(0);
      expect(m.review.mentionHint.length, `${locale}.review.mentionHint`).toBeGreaterThan(0);
      expect(m.shareDialog.transferOwnerBtn.length, `${locale}.shareDialog.transferOwnerBtn`).toBeGreaterThan(0);
      expect(m.historyDialog.savedBy("a@b.com"), `${locale}.historyDialog.savedBy`).toContain("a@b.com");
      expect(m.notifications.markAllRead.length, `${locale}.notifications.markAllRead`).toBeGreaterThan(0);
      expect(m.activity.title.length, `${locale}.activity.title`).toBeGreaterThan(0);
    }
  });
});
