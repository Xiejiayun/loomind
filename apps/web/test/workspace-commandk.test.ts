import { describe, expect, it } from "vitest";
import { buildWorkspaceCommandItems, stepCommandIndex } from "../src/workspace-commandk.js";

const LABELS = {
  myMaps: "Personal",
  sharedMaps: "Shared maps",
  createWithAi: (prompt: string) => `Create "${prompt}" with AI`,
  newMap: "New mind map",
  toggleTheme: "Toggle dark / light theme",
  toggleLang: "Switch language",
  openCollection: (name: string) => `Open: ${name}`,
  switchSpace: (name: string) => `Switch to workspace: ${name}`,
  readOnly: "Read-only",
  canEdit: "Can edit",
  workspaceSharedMeta: "Shared",
};

describe("WorkspaceCommandK model", () => {
  it("builds ordered groups without AI item when query is empty", () => {
    const items = buildWorkspaceCommandItems({
      query: "",
      intlLocale: "en-US",
      maps: [
        { id: "m1", title: "Q4 Roadmap", updatedAt: "2026-12-01T00:00:00Z", workspaceId: null, access: "owner" },
        { id: "m2", title: "Architecture Notes", updatedAt: "2026-11-30T00:00:00Z", workspaceId: "w1", access: "editor" },
      ],
      workspaces: [
        { id: "w1", name: "Engineering", role: "editor", createdAt: "2026-01-01T00:00:00Z" },
        { id: "w2", name: "Design", role: "owner", memberCount: 2, createdAt: "2026-01-01T00:00:00Z" },
      ],
      labels: LABELS,
      formatTime: () => "today",
    });

    expect(items.some((item) => item.kind === "ai")).toBe(false);
    expect(items.filter((item) => item.kind === "map").map((item) => item.label)).toEqual([
      "Q4 Roadmap",
      "Architecture Notes",
    ]);
    expect(items.find((item) => item.id === "space:personal")).toMatchObject({ label: "Open: Personal" });
    expect(items.find((item) => item.id === "space:shared")).toMatchObject({ label: "Open: Shared maps" });
    expect(items.find((item) => item.id === "space:w1")).toMatchObject({ label: "Switch to workspace: Engineering", meta: "Can edit" });
    expect(items.find((item) => item.id === "space:w2")).toMatchObject({ label: "Switch to workspace: Design", meta: "Shared" });
  });

  it("prepends AI create item and filters both maps and workspace actions by query", () => {
    const items = buildWorkspaceCommandItems({
      query: "engineer",
      intlLocale: "en-US",
      maps: [
        { id: "m1", title: "Q4 Roadmap", updatedAt: "", workspaceId: null, access: "owner" },
        { id: "m2", title: "Engineering Plan", updatedAt: "", workspaceId: "w1", access: "owner" },
      ],
      workspaces: [
        { id: "w1", name: "Engineering", role: "owner", createdAt: "" },
        { id: "w2", name: "Marketing", role: "owner", createdAt: "" },
      ],
      labels: LABELS,
      formatTime: () => "",
    });

    expect(items.map((item) => item.id)).toEqual([
      "ai-create",
      "map:m2",
      "space:w1",
    ]);
  });

  it("steps and wraps keyboard selection indices across ArrowDown, ArrowUp, Home, and End", () => {
    expect(stepCommandIndex(0, "ArrowDown", 4)).toBe(1);
    expect(stepCommandIndex(3, "ArrowDown", 4)).toBe(0);
    expect(stepCommandIndex(0, "ArrowUp", 4)).toBe(3);
    expect(stepCommandIndex(2, "Home", 4)).toBe(0);
    expect(stepCommandIndex(1, "End", 4)).toBe(3);
    expect(stepCommandIndex(0, "Enter", 4)).toBeNull();
    expect(stepCommandIndex(0, "ArrowDown", 0)).toBeNull();
  });
});
