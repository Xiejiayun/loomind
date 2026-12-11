import { describe, expect, it } from "vitest";
import {
  buildWorkspaceCommandItems,
  clampCommandIndex,
  commandOptionDomId,
  commandTargetPath,
  stepCommandIndex,
  type KnowledgeHit,
} from "../src/workspace-commandk.js";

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

const KNOWLEDGE_HITS: KnowledgeHit[] = [
  {
    mapId: "m1",
    mapTitle: "Q4 Roadmap",
    sheetId: "s1",
    topicId: "t/alpha 1",
    title: "Latency budget",
    snippet: "Keep p95 under 120ms",
  },
  {
    mapId: "m2",
    mapTitle: "Architecture Notes",
    sheetId: "s2",
    topicId: "t-beta",
    title: "Latency mitigation",
    snippet: "Cache at edge",
  },
];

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

  it("appends knowledge hits into the unified navigable item list and resolves encoded topic routes", () => {
    const items = buildWorkspaceCommandItems({
      query: "latency",
      intlLocale: "en-US",
      maps: [
        { id: "m1", title: "Latency Playbook", updatedAt: "", workspaceId: null, access: "owner" },
      ],
      workspaces: [],
      knowledgeHits: KNOWLEDGE_HITS,
      labels: LABELS,
      formatTime: () => "today",
    });

    expect(items.map((item) => `${item.group}:${item.kind}`)).toEqual([
      "ai:ai",
      "maps:map",
      "knowledge:knowledge",
      "knowledge:knowledge",
    ]);
    expect(items[2]).toMatchObject({
      id: "knowledge:m1:s1:t/alpha 1",
      label: "Latency budget",
      meta: "Q4 Roadmap",
      mapId: "m1",
      sheetId: "s1",
      topicId: "t/alpha 1",
    });
    expect(commandOptionDomId(items[2].id)).toBe("lm-cmdk-opt-knowledge:m1:s1:t/alpha 1");
    expect(commandTargetPath(items[2])).toBe("/app/mindmaps/m1?topic=t%2Falpha%201");
    expect(commandTargetPath(items[1])).toBe("/app/mindmaps/m1");
    expect(commandTargetPath(items[0])).toBeNull();
  });

  it("navigates seamlessly across regular items and knowledge hits including wrap-around and clamping", () => {
    const items = buildWorkspaceCommandItems({
      query: "latency",
      intlLocale: "en-US",
      maps: [
        { id: "m1", title: "Latency Playbook", updatedAt: "", workspaceId: null, access: "owner" },
      ],
      workspaces: [],
      knowledgeHits: KNOWLEDGE_HITS,
      labels: LABELS,
      formatTime: () => "",
    });
    const total = items.length; // 4: ai, map, knowledge[0], knowledge[1]

    // ArrowDown steps from regular items into knowledge hits and wraps back to 0
    expect(stepCommandIndex(1, "ArrowDown", total)).toBe(2);
    expect(items[2].kind).toBe("knowledge");
    expect(stepCommandIndex(2, "ArrowDown", total)).toBe(3);
    expect(stepCommandIndex(3, "ArrowDown", total)).toBe(0);

    // ArrowUp from 0 wraps to the last knowledge hit, then steps back into regular items
    expect(stepCommandIndex(0, "ArrowUp", total)).toBe(3);
    expect(items[3].kind).toBe("knowledge");
    expect(stepCommandIndex(2, "ArrowUp", total)).toBe(1);
    expect(items[1].kind).toBe("map");

    // End jumps to final knowledge hit; Home jumps back to first item
    expect(stepCommandIndex(0, "End", total)).toBe(3);
    expect(stepCommandIndex(3, "Home", total)).toBe(0);

    // Clamping handles shrinking result lists (e.g. knowledge hits clearing on query change)
    expect(clampCommandIndex(3, 2)).toBe(1);
    expect(clampCommandIndex(-2, 2)).toBe(0);
    expect(clampCommandIndex(0, 0)).toBe(-1);
    expect(stepCommandIndex(99, "ArrowDown", total)).toBe(0);
  });

  it("includes import file and template actions when labels are provided", () => {
    const items = buildWorkspaceCommandItems({
      query: "",
      intlLocale: "en-US",
      maps: [],
      workspaces: [],
      labels: {
        ...LABELS,
        importFile: "Import file (.xmind / .md / .opml / .json)",
        browseTemplates: "Create from built-in template",
      },
      formatTime: () => "",
    });
    expect(items.find((item) => item.id === "action:import-file")).toMatchObject({ kind: "import-file" });
    expect(items.find((item) => item.id === "action:templates")).toMatchObject({ kind: "templates" });
  });

  it("omits Shared maps collection action when showShared is false", () => {
    const items = buildWorkspaceCommandItems({
      query: "",
      intlLocale: "en-US",
      maps: [],
      workspaces: [],
      showShared: false,
      labels: LABELS,
      formatTime: () => "",
    });
    expect(items.find((item) => item.id === "space:personal")).toMatchObject({ label: "Open: Personal" });
    expect(items.find((item) => item.id === "space:shared")).toBeUndefined();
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
