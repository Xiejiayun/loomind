import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createDocument, createSheet, createTopic, LayoutEngine } from "@loomind/core";
import { buildAiProposals, type MindmapIntentSpec, type OutlineDraft, type PivotSuggestion } from "@loomind/ai";
import type { AiChatMessage } from "../src/ai-runtime.js";
import {
  buildApprovedOutlineDraft,
  buildAssumptionPivotPrompt,
  buildAssumptionPivotSteer,
  buildChatSourcePassages,
  buildMultiTurnChatHistory,
  countTopicSubtree,
  filterProposalSelectedChildren,
  resolveUndoableAiMessageId,
  shouldAutoEnableSpatialDiff,
} from "../src/chrome/ai-intent-helpers.js";
import {
  ClarifyIntentCard,
  IntentSpecCapsule,
  OutlineDraftCard,
  PivotSuggestionsBar,
} from "../src/chrome/AiIntentWidgets.js";
import {
  computeSpatialDiffPlacement,
  pickFocusTopicAfterDelete,
  shouldAutoFitStreamingBounds,
} from "../src/canvas/craft-helpers.js";
import { SpatialDiffBar, SpatialDiffLayer } from "../src/canvas/SpatialDiffLayer.js";
import { TopicQuickPill } from "../src/canvas/TopicQuickPill.js";
import { resolveInitialLeftPanel } from "../src/chrome/left-panel.js";

const SAMPLE_SPEC: MindmapIntentSpec = {
  topic: "Q3 Product Launch",
  goalSummary: "Plan Q3 launch milestones and owners",
  inputKind: "topic_seed",
  goalArchetype: "execution_plan",
  recommendedStructure: "timeline",
  granularity: "deep_actionable",
  audienceAndTone: { tone: "actionable" },
  groundingPolicy: "none",
  constraints: { includeTasks: true },
  ambiguity: {
    score: 0.25,
    assumptions: [
      {
        key: "horizon",
        label: "Time Horizon",
        value: "Q3 (12 weeks)",
        alternatives: ["30 days", "H2 roadmap"],
      },
    ],
  },
};

describe("Wave 3 AI intent helpers & widgets", () => {
  it("retains the source task identity so the Worker can scope continuation history", () => {
    const history = buildMultiTurnChatHistory([
      { id: "source-u", role: "user", content: "Compare selected sources", sourceTaskId: "task-1" },
      { id: "source-a", role: "assistant", content: "A differs from B", sourceTaskId: "task-1", status: "done" },
      { id: "ordinary", role: "user", content: "An unrelated question" },
    ]);
    expect(history.filter((turn) => turn.sourceTaskId === "task-1").map((turn) => turn.content)).toEqual([
      "Compare selected sources", "A differs from B",
    ]);
    expect(history[2]).not.toHaveProperty("sourceTaskId");
  });
  it("guards AI undo strictly to the latest unedited AI mutation", () => {
    const msgs: AiChatMessage[] = [
      {
        id: "a-1",
        role: "assistant",
        content: "First edit",
        mutation: { summary: "Updated branch A", targetTopicId: "a", appliedDocVersion: 1 },
      },
      {
        id: "a-2",
        role: "assistant",
        content: "Second edit",
        mutation: { summary: "Updated branch B", targetTopicId: "b", appliedDocVersion: 2 },
      },
    ];

    // Only latest message is undoable when doc version matches
    expect(
      resolveUndoableAiMessageId(msgs, {
        canUndo: true,
        readOnly: false,
        currentDocVersion: 2,
        latestMutationMessageId: "a-2",
        latestMutationDocVersion: 2,
      }),
    ).toBe("a-2");

    // Disabled immediately after any subsequent manual user edit (docVersion advanced to 3)
    expect(
      resolveUndoableAiMessageId(msgs, {
        canUndo: true,
        readOnly: false,
        currentDocVersion: 3,
        latestMutationMessageId: "a-2",
        latestMutationDocVersion: 2,
      }),
    ).toBeNull();

    // Disabled when store has no undo stack or readOnly
    expect(
      resolveUndoableAiMessageId(msgs, {
        canUndo: false,
        readOnly: false,
        currentDocVersion: 2,
        latestMutationMessageId: "a-2",
        latestMutationDocVersion: 2,
      }),
    ).toBeNull();
    expect(
      resolveUndoableAiMessageId(msgs, {
        canUndo: true,
        readOnly: true,
        currentDocVersion: 2,
        latestMutationMessageId: "a-2",
        latestMutationDocVersion: 2,
      }),
    ).toBeNull();
  });

  it("slices long pasted notes in chat into traceable sourcePassages", () => {
    const short = buildChatSourcePassages("Compare Postgres vs MySQL");
    expect(short.sourcePassages).toBeUndefined();
    expect(short.prompt).toBe("Compare Postgres vs MySQL");

    const longNotes = [
      "Summarize our Q3 architecture review notes into a decision map.",
      "",
      "1. Storage Layer: We evaluated Cloudflare D1 and Turso SQLite for edge reads. D1 integrates natively with Workers and keeps p95 reads under 15ms.",
      "2. Real-time CRDT: Loro WASM gives us deterministic history and sub-millisecond local patches, reducing conflict loss on mobile Safari.",
      "3. AI Grounding: Only factual vendor comparisons should invoke web search; pasted meeting transcripts must remain user-source grounded with line citations.",
      "4. Rollout Plan: Ship schema upgrades first, then enable AI intent routing behind an eval gate covering 90+ bilingual prompts.",
    ].join("\n");

    const sliced = buildChatSourcePassages(longNotes);
    expect(sliced.sourcePassages).toBeDefined();
    expect(sliced.sourcePassages!.length).toBeGreaterThan(0);
    expect(sliced.sourcePassages![0].locator).toMatch(/^L\d+/);
    expect(sliced.prompt).toContain("Q3 architecture review");
  });

  it("builds edited outline drafts while enforcing minimum 2 branches", () => {
    const draft: OutlineDraft = {
      title: "Launch Plan",
      structure: "timeline",
      granularity: "standard",
      branches: [
        { id: "b1", title: "Discovery" },
        { id: "b2", title: "Build" },
        { id: "b3", title: "Launch" },
      ],
    };

    const edited = buildApprovedOutlineDraft(draft, new Set(["b1", "b3"]), { b3: "GA Launch" });
    expect(edited?.branches.map((b) => b.title)).toEqual(["Discovery", "GA Launch"]);

    const tooFew = buildApprovedOutlineDraft(draft, new Set(["b1"]), {});
    expect(tooFew).toBeNull();
  });

  it("auto-enables Spatial Diff safety net on rich maps while honoring explicit toggle", () => {
    expect(
      shouldAutoEnableSpatialDiff({
        intent: "chat",
        explicitReviewMode: null,
        topicCount: 10,
        hasProposalHandler: true,
      }),
    ).toBe(true);
    expect(
      shouldAutoEnableSpatialDiff({
        intent: "chat",
        explicitReviewMode: false,
        topicCount: 10,
        hasProposalHandler: true,
      }),
    ).toBe(false);
    expect(
      shouldAutoEnableSpatialDiff({
        intent: "generate_map",
        explicitReviewMode: true,
        topicCount: 10,
        hasProposalHandler: true,
      }),
    ).toBe(false);
  });

  it("renders compact collapsed Tier A capsule, Tier B clarify card, Tier C outline draft card, and Pivot chips", () => {
    const capsuleHtml = renderToStaticMarkup(
      React.createElement(IntentSpecCapsule, {
        spec: SAMPLE_SPEC,
        isDark: false,
        onPivotAssumption: () => {},
      }),
    );
    expect(capsuleHtml).toContain('data-intent-capsule="true"');
    // Compact single-row default keeps chat calm (assumptions expand on demand via aria-expanded)
    expect(capsuleHtml).toContain('aria-expanded="false"');
    expect(capsuleHtml).not.toContain("30 days");

    const clarifyHtml = renderToStaticMarkup(
      React.createElement(ClarifyIntentCard, {
        data: {
          spec: SAMPLE_SPEC,
          quotaCharged: false,
          questions: [
            {
              id: "q1",
              question: "Primary goal?",
              options: [
                { id: "o1", label: "Action plan" },
                { id: "o2", label: "Compare options" },
              ],
            },
          ],
        },
        isDark: false,
        onSubmitAnswers: () => {},
        onSkipDefault: () => {},
      }),
    );
    expect(clarifyHtml).toContain('data-clarify-card="true"');
    expect(clarifyHtml).toContain("Action plan");

    const outlineHtml = renderToStaticMarkup(
      React.createElement(OutlineDraftCard, {
        data: {
          spec: SAMPLE_SPEC,
          outline: {
            title: "Q3 Launch",
            structure: "timeline",
            granularity: "standard",
            branches: [
              { id: "b1", title: "Phase 1" },
              { id: "b2", title: "Phase 2" },
            ],
          },
        },
        isDark: false,
        onConfirmOutline: () => {},
      }),
    );
    expect(outlineHtml).toContain('data-outline-draft-card="true"');
    expect(outlineHtml).toContain("Phase 1");

    const pivots: PivotSuggestion[] = [
      {
        id: "p1",
        label: "Switch to Matrix",
        kind: "switch_structure",
        prompt: "Restructure as matrix",
        structure: "matrix",
        action: "generate_map",
      },
    ];
    const pivotHtml = renderToStaticMarkup(
      React.createElement(PivotSuggestionsBar, {
        suggestions: pivots,
        onSelectPivot: () => {},
      }),
    );
    expect(pivotHtml).toContain('data-pivot-suggestions="true"');
    expect(pivotHtml).toContain("Switch to Matrix");

    expect(buildAssumptionPivotPrompt(SAMPLE_SPEC, "Horizon", "30 days", "en")).toContain("30 days");
    expect(resolveInitialLeftPanel({ readOnly: false, hasInitialAiPayload: true })).toBe("ai");
  });

  it("preserves original Chinese query language and emits structured steer overrides when pivoting assumptions in English UI", () => {
    const zhSpecInEnUi: MindmapIntentSpec = {
      ...SAMPLE_SPEC,
      topic: "北京历史",
      goalSummary: 'Strategy & ideation for "北京历史"',
      goalArchetype: "brainstorm_strategy",
      recommendedStructure: "timeline",
      granularity: "standard",
      constraints: { language: "Chinese" },
    };

    const prompt = buildAssumptionPivotPrompt(zhSpecInEnUi, "Layout", "mindmap", "en");
    expect(prompt).toContain("围绕「北京历史」");
    expect(prompt).toContain("mindmap");
    expect(prompt).not.toContain("Refine ");

    // Also infers Chinese from spec.topic even if constraints.language was absent on older cached specs
    const legacySpecNoLang: MindmapIntentSpec = {
      ...zhSpecInEnUi,
      constraints: {},
    };
    expect(buildAssumptionPivotPrompt(legacySpecNoLang, "Layout", "mindmap", "en")).toContain("围绕「北京历史」");

    // Structured steer overrides map Layout / Scenario / Depth assumption clicks cleanly
    expect(buildAssumptionPivotSteer("structure", "mindmap")).toEqual({ structure: "mindmap", action: "generate_map" });
    expect(buildAssumptionPivotSteer("goalArchetype", "Execution roadmap")).toEqual({
      goalArchetype: "execution_plan",
      action: "generate_map",
    });
    expect(buildAssumptionPivotSteer("granularity", "Deep actionable")).toEqual({
      granularity: "deep_actionable",
      action: "generate_map",
    });
  });
});

describe("Wave 3 Editor Craft helpers & Spatial Diff", () => {
  it("focuses nearest surviving sibling or parent after deleting topics", () => {
    const c1 = createTopic("c1", "First");
    const c2 = createTopic("c2", "Second");
    const c3 = createTopic("c3", "Third");
    const parent = createTopic("p", "Parent", { children: [c1, c2, c3] });
    const root = createTopic("root", "Root", { children: [parent] });
    const sheet = createSheet("s", "Sheet", root);

    expect(countTopicSubtree(root)).toBe(5);
    // Deleting middle sibling -> focuses next sibling c3
    expect(pickFocusTopicAfterDelete(sheet, ["c2"])).toBe("c3");
    // Deleting last sibling -> focuses previous sibling c2
    expect(pickFocusTopicAfterDelete(sheet, ["c3"])).toBe("c2");
    // Deleting all children -> focuses parent p instead of root
    expect(pickFocusTopicAfterDelete(sheet, ["c1", "c2", "c3"])).toBe("p");
    // Deleting only child of root -> falls back to root
    expect(pickFocusTopicAfterDelete(sheet, ["p"])).toBe("root");
  });

  it("computes collision-avoiding Spatial Diff placements and filters selected children", () => {
    const a = createTopic("a", "Alpha");
    const b = createTopic("b", "Beta");
    const root = createTopic("root", "Root", { children: [a, b] });
    const doc = createDocument([createSheet("sheet", "Org", root, { structure: "org" })]);
    const layout = new LayoutEngine().compute(doc);

    const proposals = buildAiProposals(doc, "sheet", [
      {
        kind: "addChildren",
        targetTopicId: "a",
        items: [{ title: "Child 1" }, { title: "Child 2" }, { title: "Child 3" }],
      },
      {
        kind: "setTitle",
        targetTopicId: "b",
        title: "Beta v2",
      },
    ]);
    expect(proposals).toHaveLength(2);

    const p0 = computeSpatialDiffPlacement(layout, proposals[0], []);
    expect(p0).not.toBeNull();
    const p1 = computeSpatialDiffPlacement(layout, proposals[1], [
      { x: p0!.cardX, y: p0!.cardY, width: p0!.cardWidth, height: p0!.totalHeight },
    ]);
    expect(p1).not.toBeNull();

    // Filter single-child selections inside addChildren
    const filtered = filterProposalSelectedChildren(proposals[0], new Set([0, 2]));
    expect(filtered?.op.kind).toBe("addChildren");
    if (filtered?.op.kind === "addChildren") {
      expect(filtered.op.items.map((item) => item.title)).toEqual(["Child 1", "Child 3"]);
    }
    expect(filterProposalSelectedChildren(proposals[0], new Set())).toBeNull();

    // Verify SSR rendering of SpatialDiffLayer, SpatialDiffBar, and TopicQuickPill
    const diffHtml = renderToStaticMarkup(
      React.createElement(SpatialDiffLayer, {
        layout,
        proposals,
        isDark: false,
        onAccept: () => {},
        onReject: () => {},
      }),
    );
    expect(diffHtml).toContain('type="checkbox"');
    expect(diffHtml).toContain("Child 1");

    const barHtml = renderToStaticMarkup(
      React.createElement(SpatialDiffBar, {
        proposals,
        isDark: false,
        onFocusTopic: () => {},
        onAcceptAll: () => {},
        onRejectAll: () => {},
      }),
    );
    expect(barHtml).toContain("max-w-[calc(100%-1rem)]");

    const pillHtml = renderToStaticMarkup(
      React.createElement(TopicQuickPill, {
        topic: a,
        layoutNode: layout.nodes.get("a")!,
        spatialIndex: layout.spatialIndex,
        dockInset: 0,
        camera: { x: 200, y: 200, scale: 1 },
        viewportSize: { width: 1000, height: 700 },
        isDark: false,
        onRunAiAction: () => {},
        onAddChild: () => {},
        onToggleTask: () => {},
        onOpenNote: () => {},
        onOpenMoreMenu: () => {},
      }),
    );
    expect(pillHtml).toContain('data-topic-quick-pill="true"');
  });

  it("gates streaming Auto-Fit cleanly on streaming status, manual camera move, and meaningful bounds growth", () => {
    const small = { x: 0, y: 0, width: 120, height: 40 };
    const tinyDelta = { x: 0, y: 0, width: 128, height: 44 };
    const grown = { x: -40, y: -20, width: 420, height: 260 };
    const vp = { width: 1000, height: 700 };

    expect(shouldAutoFitStreamingBounds({ isStreaming: false, userMovedCamera: false, prevBounds: small, nextBounds: grown, viewport: vp })).toBe(false);
    expect(shouldAutoFitStreamingBounds({ isStreaming: true, userMovedCamera: true, prevBounds: small, nextBounds: grown, viewport: vp })).toBe(false);
    expect(shouldAutoFitStreamingBounds({ isStreaming: true, userMovedCamera: false, prevBounds: small, nextBounds: tinyDelta, viewport: vp })).toBe(false);
    expect(shouldAutoFitStreamingBounds({ isStreaming: true, userMovedCamera: false, prevBounds: small, nextBounds: grown, viewport: vp })).toBe(true);
  });

  it("builds multi-turn chat history with 10-turn retention, filtering failed turns, and encoding Spatial Diff outcomes", () => {
    const msgs: AiChatMessage[] = [
      { id: "u1", role: "user", content: "First turn" },
      { id: "a1", role: "assistant", content: "Failed response", status: "error" },
      { id: "a2", role: "assistant", content: "Stopped response", status: "stopped" },
      { id: "a3", role: "assistant", content: "Still streaming...", pending: true, status: "running" },
      ...Array.from({ length: 12 }, (_, idx): AiChatMessage => ({
        id: `m-${idx}`,
        role: idx % 2 === 0 ? "user" : "assistant",
        content: idx === 11 ? "X".repeat(900) : `Message ${idx}`,
        ...(idx === 9
          ? {
              mutation: { summary: "Added 3 children", targetTopicId: "t1" },
              proposals: [
                { id: "p1", kind: "add", sheetId: "s1", targetTopicId: "t1", targetTitle: "Branch", title: "Add A", op: { kind: "setTitle", targetTopicId: "t1", title: "A" }, status: "pending" },
                { id: "p2", kind: "modify", sheetId: "s1", targetTopicId: "t1", targetTitle: "Branch", title: "Note B", op: { kind: "setTitle", targetTopicId: "t1", title: "B" }, status: "pending" },
              ],
            }
          : {}),
      })),
    ];

    const liveProposals: NonNullable<AiChatMessage["proposals"]> = [
      { id: "p1", kind: "add", sheetId: "s1", targetTopicId: "t1", targetTitle: "Branch", title: "Add A", op: { kind: "setTitle", targetTopicId: "t1", title: "A" }, status: "accepted" },
      { id: "p2", kind: "modify", sheetId: "s1", targetTopicId: "t1", targetTitle: "Branch", title: "Note B", op: { kind: "setTitle", targetTopicId: "t1", title: "B" }, status: "rejected" },
    ];

    const history = buildMultiTurnChatHistory(msgs, liveProposals);
    expect(history).toHaveLength(10);
    expect(history.some((h) => h.content.includes("Failed") || h.content.includes("Stopped") || h.content.includes("Still streaming"))).toBe(false);
    expect(history[history.length - 1].content.length).toBe(800);
    const withProposals = history.find((h) => h.content === "Message 9");
    expect(withProposals?.resultSummary).toContain("Added 3 children");
    expect(withProposals?.resultSummary).toContain("accepted=1");
    expect(withProposals?.resultSummary).toContain("rejected=1");
  });
});
