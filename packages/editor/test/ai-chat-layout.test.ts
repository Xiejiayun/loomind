import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createDocument,
  createMindmapStore,
  createSheet,
  createTopic,
  LayoutEngine,
  setLocale,
} from "@loomind/core";
import { createHttpAiTransport, type AiExecutionStep, type MindmapIntentSpec } from "@loomind/ai";
import { MindmapStoreContext } from "../src/context.js";
import { MindmapEditor } from "../src/MindmapEditor.js";
import { AiChatPanel, type AiChatMessage } from "../src/chrome/AiChatPanel.js";
import {
  formatTopicPlaceholder,
  isRedundantMutationSummary,
  isRedundantUserContextLabel,
  resolveVisibleStepDetail,
  shouldAutoExpandRunTrace,
  shouldShowPendingPlaceholder,
} from "../src/chrome/ai-chat-presentation.js";
import { getEditorMessages } from "../src/i18n.js";

afterEach(() => {
  setLocale("zh");
});

const LONG_PROMPT = "Lecun Yang的JEPG理论是什么，最近浙江大学号称解决了，又是什么意思";

const SAMPLE_INTENT_SPEC: MindmapIntentSpec = {
  topic: LONG_PROMPT,
  goalSummary: "Explain JEPA and recent research",
  inputKind: "topic_seed",
  goalArchetype: "brainstorm_strategy",
  recommendedStructure: "mindmap",
  granularity: "standard",
  audienceAndTone: { tone: "analytical" },
  groundingPolicy: "web_verify",
  constraints: {},
  ambiguity: {
    score: 0.2,
    assumptions: [
      {
        key: "structure",
        label: "Layout",
        value: "mindmap",
        alternatives: ["logic", "timeline"],
      },
    ],
  },
};

function renderPanel(options: {
  locale?: "en" | "zh";
  rootTitle?: string;
  seedTitle?: string;
  children?: ReturnType<typeof createTopic>[];
  selectedTopicIds?: string[];
  messages?: AiChatMessage[];
  readOnly?: boolean;
  trialRemaining?: number;
  webSearchRequired?: boolean;
  imageSearchAvailable?: boolean;
  multiModelCouncilAvailable?: boolean;
}) {
  setLocale(options.locale ?? "en");
  const root = createTopic("root", options.rootTitle ?? LONG_PROMPT, {
    children: options.children ?? [createTopic("c1", "Core Idea")],
  });
  const doc = createDocument([createSheet("s1", "Sheet", root)]);
  const layout = new LayoutEngine().compute(doc, "s1");
  const store = createMindmapStore(doc);
  if (options.selectedTopicIds) {
    store.getState().selectTopics(options.selectedTopicIds);
  }
  const messages = options.messages ?? [];
  const tier = options.trialRemaining === undefined ? "pro" : "free";
  return renderToStaticMarkup(
    React.createElement(MindmapStoreContext.Provider, {
      value: store,
      children: React.createElement(AiChatPanel, {
        open: true,
        embedded: true,
        isDark: false,
        layout,
        seedTitle: options.seedTitle,
        readOnly: options.readOnly,
        onConfigureSources: () => {},
        onAddProposals: () => {},
        onClose: () => {},
        chatPersistence: {
          loadCached: () => messages,
          saveMessages: () => {},
          clearMessages: () => {},
        },
        aiRuntime: {
          tier,
          onUpgradeToPro: tier === "free" ? () => {} : undefined,
          transport: createHttpAiTransport(),
          config: {
            tier,
            available: true,
            isMock: false,
            providerLabel: "Test",
            modelLabel: "Fixture",
            dailyLimit: 100,
            remainingToday: options.trialRemaining ?? 100,
            requiresLogin: false,
            webSearchAvailable: true,
            webSearchRequired: options.webSearchRequired ?? false,
            imageSearchAvailable: options.imageSearchAvailable ?? true,
            multiModelCouncilAvailable: options.multiModelCouncilAvailable ?? true,
          },
        },
      }),
    }),
  );
}

describe("AI Chat presentation helpers", () => {
  it("preserves short topic placeholders verbatim and truncates long titles cleanly", () => {
    const en = getEditorMessages("en").aiChat;
    const zh = getEditorMessages("zh").aiChat;

    expect(formatTopicPlaceholder("Solide", en.inputPlaceholderTopic)).toBe('Ask AI about "Solide"…');

    const longEn = formatTopicPlaceholder(LONG_PROMPT, en.inputPlaceholderTopic);
    expect(longEn).toMatch(/^Ask AI about ".*…"$/);
    expect(longEn).not.toContain('…"…');
    expect(longEn.length).toBeLessThan(40);

    const longZh = formatTopicPlaceholder(LONG_PROMPT, zh.inputPlaceholderTopic);
    expect(longZh).toContain("…");
    expect(longZh.length).toBeLessThan(36);
  });

  it("suppresses step details that echo the prompt, title, or earlier step while keeping diagnostic details", () => {
    const seen = new Set<string>();
    const webStep: AiExecutionStep = {
      id: "web-search",
      phase: "search",
      status: "running",
      title: "Searching the web…",
      detail: LONG_PROMPT,
    };
    const imgStep: AiExecutionStep = {
      id: "media-search",
      phase: "search",
      status: "running",
      title: "Searching for images…",
      detail: LONG_PROMPT,
    };
    const timeoutStep: AiExecutionStep = {
      id: "media-enrich",
      phase: "execute",
      status: "done",
      title: "Found 7 images · assigned 3",
      detail: "Semantic matcher timed out",
    };
    const dupTimeoutStep: AiExecutionStep = {
      id: "media-enrich-2",
      phase: "execute",
      status: "done",
      title: "Second pass",
      detail: "Semantic matcher timed out",
    };

    expect(resolveVisibleStepDetail(webStep, LONG_PROMPT, seen)).toBeUndefined();
    expect(resolveVisibleStepDetail(imgStep, LONG_PROMPT, seen)).toBeUndefined();
    expect(resolveVisibleStepDetail(timeoutStep, LONG_PROMPT, seen)).toBe("Semantic matcher timed out");
    expect(resolveVisibleStepDetail(dupTimeoutStep, LONG_PROMPT, seen)).toBeUndefined();
  });

  it("avoids auto-expanding single-step runs with no extra detail and hides redundant pending copy", () => {
    const oneStep: AiExecutionStep[] = [
      { id: "web-search", phase: "search", status: "running", title: "Searching the web…", detail: LONG_PROMPT },
    ];
    const twoSteps: AiExecutionStep[] = [
      ...oneStep,
      { id: "media-search", phase: "search", status: "running", title: "Searching for images…", detail: LONG_PROMPT },
    ];

    expect(shouldAutoExpandRunTrace(oneStep, false, true, LONG_PROMPT)).toBe(false);
    expect(shouldAutoExpandRunTrace(twoSteps, false, true, LONG_PROMPT)).toBe(true);
    expect(shouldAutoExpandRunTrace(twoSteps, false, false, LONG_PROMPT)).toBe(false);

    expect(shouldShowPendingPlaceholder({ pending: true, content: "Waiting for results…" }, "Waiting for results…", true)).toBe(false);
    expect(shouldShowPendingPlaceholder({ pending: true, content: "Waiting for results…", intentSpec: SAMPLE_INTENT_SPEC }, "Waiting for results…", false)).toBe(false);
    expect(shouldShowPendingPlaceholder({ pending: true, content: "Waiting for results…" }, "Waiting for results…", false)).toBe(true);
  });

  it("detects redundant mutation summaries and duplicate user context labels", () => {
    expect(isRedundantMutationSummary("Mapped Cloudflare D1.", "Mapped Cloudflare D1.")).toBe(true);
    expect(isRedundantMutationSummary("Branch updated", "Canvas updated · Branch updated")).toBe(true);
    expect(isRedundantMutationSummary("已展开子主题", "画布已更新 · 已展开子主题")).toBe(true);
    expect(isRedundantMutationSummary("Explained JEPA details.", "Canvas updated · Added 4 branches")).toBe(false);

    expect(isRedundantUserContextLabel(LONG_PROMPT, LONG_PROMPT)).toBe(true);
    expect(isRedundantUserContextLabel("Expand this branch", "Core Idea")).toBe(false);
  });
});

describe("AiChatPanel ergonomic layout", () => {
  it("uses the host handoff without loading chat history, but never replaces a read-only viewer with it", () => {
    setLocale("en");
    const loadCached = vi.fn(() => []);
    const props = {
      initialAiPrompt: "Generate my map",
      aiHandoff: React.createElement("button", null, "Continue in my workspace"),
      chatPersistence: { loadCached, saveMessages: () => {}, clearMessages: () => {} },
    };
    const editable = renderToStaticMarkup(React.createElement(MindmapEditor, props));
    expect(editable).toContain("Continue in my workspace");
    expect(editable).toContain("Close AI panel");
    expect(editable).not.toContain("<textarea");
    expect(loadCached).not.toHaveBeenCalled();

    const viewer = renderToStaticMarkup(React.createElement(MindmapEditor, { ...props, readOnly: true, leftPanel: "ai" }));
    expect(viewer).not.toContain("Continue in my workspace");
    expect(loadCached).toHaveBeenCalled();
  });

  it("still shows a real trial balance and only replaces the composer when the trial is exhausted", () => {
    const available = renderPanel({ trialRemaining: 2 });
    expect(available).toContain("2 tries left");
    expect(available).toContain("<textarea");
    expect(available).not.toContain("Sign in &amp; save map");

    const exhausted = renderPanel({ trialRemaining: 0 });
    expect(exhausted).toContain("Trial limit reached");
    expect(exhausted).toContain("Sign in &amp; save map");
    expect(exhausted).not.toContain("<textarea");
  });

  it("eliminates redundant prompt echoes, boilerplate disclaimers, and duplicate headings during streaming", () => {
    const html = renderPanel({
      locale: "en",
      selectedTopicIds: ["root"],
      webSearchRequired: true,
      messages: [
        { id: "u1", role: "user", content: LONG_PROMPT, contextLabel: LONG_PROMPT },
        {
          id: "a1",
          role: "assistant",
          content: "Waiting for results…",
          pending: true,
          status: "running",
          requestPrompt: LONG_PROMPT,
          intentSpec: SAMPLE_INTENT_SPEC,
          steps: [
            { id: "web-search", phase: "search", status: "running", title: "Searching the web…", detail: LONG_PROMPT },
            { id: "media-search", phase: "search", status: "running", title: "Searching for images…", detail: LONG_PROMPT },
          ],
        },
      ],
    });

    // Unified header always shows AI Chat title and moves Regenerate out of the footer
    expect(html).toContain("AI Chat");
    expect(html).toContain('aria-label="Regenerate entire map…"');

    // No noisy "Execution Steps" subheading when there is no plan goal
    expect(html).not.toContain("Execution Steps");
    // No redundant "Waiting for results…" when live steps are already showing
    expect(html).not.toContain("Waiting for results…");
    // No 2-line search boilerplate permanently clogging the active composer
    expect(html).not.toContain("Web search and image search run automatically before every turn");

    // Prompt appears in user bubble + `@ context` pill only — NOT echoed in step details or full-length placeholder
    const promptOccurrences = html.split(LONG_PROMPT).length - 1;
    expect(promptOccurrences).toBe(2);

    // Sources & Options actions live cleanly inside the unified composer toolbar with accessible names
    expect(html).toContain('aria-label="Start or replace a source task"');
    expect(html).toContain('aria-label="AI generation options"');
    expect(html).toContain("Topic actions");
  });

  it("shows onboarding search hint cleanly in the empty Pro state without cluttering active chats", () => {
    const html = renderPanel({
      locale: "en",
      messages: [],
      webSearchRequired: false,
    });

    expect(html).toContain("Web search runs only when live facts or docs are needed");
  });

  it("avoids repeating identical assistant summary copy in the applied mutation footer", () => {
    const summary = "Mapped Cloudflare D1 from official documentation.";
    const html = renderPanel({
      locale: "en",
      messages: [
        { id: "u1", role: "user", content: "Cloudflare D1" },
        {
          id: "a1",
          role: "assistant",
          content: summary,
          status: "done",
          steps: [{ id: "web-search", phase: "search", status: "done", title: "Found 2 sources" }],
          mutation: { summary, targetTopicId: "root" },
          outcome: {
            summary,
            appliedCount: 1,
            stats: { addedNodes: 4, updatedNodes: 0 },
            highlights: [{ topicId: "c1", title: "Core Idea" }],
          },
        },
      ],
    });

    // Summary sentence rendered once (not duplicated inside mutation footer)
    expect(html.split(summary).length - 1).toBe(1);
    expect(html).toContain("Locate node");
    expect(html).toContain("Core Idea");
  });

  it("hides redundant topic context chip during initial seed generation and deduplicates layout badge", () => {
    const seedHtml = renderPanel({
      locale: "en",
      rootTitle: LONG_PROMPT,
      seedTitle: LONG_PROMPT,
      children: [],
      selectedTopicIds: ["root"],
      messages: [{ id: "u1", role: "user", content: LONG_PROMPT }],
    });
    expect(seedHtml).not.toContain("Topic actions");
    expect(seedHtml.split(LONG_PROMPT).length - 1).toBe(1);

    const completedHtml = renderPanel({
      locale: "en",
      messages: [
        { id: "u1", role: "user", content: "JEPA" },
        {
          id: "a1",
          role: "assistant",
          content: "Summary ready.",
          status: "done",
          intentSpec: SAMPLE_INTENT_SPEC,
          steps: [{ id: "web-search", phase: "search", status: "done", title: "Found 2 sources" }],
          mutation: { summary: "Summary ready.", targetTopicId: "root" },
          outcome: {
            summary: "Summary ready.",
            appliedCount: 1,
            stats: { addedNodes: 4, updatedNodes: 0, layoutChanged: "mindmap" },
            highlights: [{ topicId: "c1", title: "Core Idea" }],
          },
        },
      ],
    });
    expect(completedHtml).toContain("Mind Map");
    expect(completedHtml).not.toContain("Layout: Mind Map");
  });

  it("renders a compact Read-only badge in the header and omits the composer in read-only mode", () => {
    const html = renderPanel({
      locale: "en",
      readOnly: true,
      messages: [],
    });

    expect(html).toContain("Read-only");
    expect(html).not.toContain("<textarea");
  });
});
