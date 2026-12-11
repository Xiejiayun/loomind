import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { getLocale, setLocale, SUPPORTED_LOCALES, type PitchQaItem, type PitchSlideV2, type PitchSpeakerNotes } from "@loomind/core";
import { ensureEditorLocale, getEditorMessages } from "../src/i18n.js";
import { SpeakerScriptPreview } from "../src/pitch/SpeakerScriptPreview.js";
import { PitchProposalChanges } from "../src/pitch/PitchProposalChanges.js";

const originalLocale = getLocale();
afterEach(() => setLocale(originalLocale));

describe("complete raw Pitch review", () => {
  it("renders all six script fields without splitting, clipping or converting absent and blank values", () => {
    setLocale("en");
    const before: PitchSpeakerNotes = {
      talkingPoints: ["First line\nSecond line", "", "x".repeat(395) + "TAIL"],
      overflowText: "o".repeat(2385) + "OVERFLOW-TAIL", transitionToNext: "Transition\nkept",
      caveatsAndSources: ["Source\ncontinuation", ""], estimatedSeconds: 900,
    };
    const after: PitchSpeakerNotes = { ...before, openingHook: "", talkingPoints: ["After\nscript", ""], estimatedSeconds: 10 };
    const snapshot = structuredClone({ before, after });
    const html = renderToStaticMarkup(React.createElement(SpeakerScriptPreview, { before, after, isDark: false }));
    for (const field of ["openingHook", "talkingPoints", "overflowText", "transitionToNext", "caveatsAndSources", "estimatedSeconds"]) {
      expect(html.match(new RegExp(`data-pitch-script-field="${field}"`, "g"))).toHaveLength(2);
    }
    expect(html).toContain('data-pitch-script-field="openingHook" data-presence="absent"');
    expect(html).toContain('data-pitch-script-field="openingHook" data-presence="empty"');
    expect(html).toContain('data-pitch-script-index="1" data-presence="empty"');
    expect(html).toContain('data-pitch-script-value="" data-presence="empty" class="whitespace-pre-wrap"></span>');
    for (const value of [...before.talkingPoints, before.overflowText!, before.transitionToNext!, ...before.caveatsAndSources, "After\nscript"]) expect(html).toContain(value);
    expect(html).not.toMatch(/<(input|textarea)\b/);
    expect({ before, after }).toEqual(snapshot);
  });

  it("exposes omitted content, retained verification and the complete final Q&A before acceptance", () => {
    setLocale("en");
    const before: PitchSlideV2 = {
      slideId: "same", archetype: "structured-list", headline: "Raw review", headlineEpistemic: "synthesis",
      blocks: [0, 1, 2, 3].map((index) => ({ kind: "callout", id: "same", tone: "thesis", label: `Label ${index}`,
        content: { text: `Original ${index}`, epistemic: "synthesis", sourceRefs: [] } })),
      speakerNotes: { talkingPoints: [], caveatsAndSources: [] }, sourceTopicIds: [], sourceHashes: {},
      groundingWarnings: [{ key: "manual:source-review", message: "Manually edited source content requires verification." }],
    };
    const after = structuredClone(before);
    const last = after.blocks[3];
    if (last.kind === "callout") last.content.text = "Changed fourth block\n" + "z".repeat(550) + "FOURTH-TAIL";
    const qa: PitchQaItem = {
      id: "qa-one", persona: "Finance", question: "Full question\nsecond line",
      suggestedAnswer: { text: "Complete answer\nANSWER-TAIL", epistemic: "synthesis",
        sourceRefs: [{ topicId: "topic-source", field: "citation", citationId: "citation-source", locator: "Page 9" }],
        placeholderPrompt: "Follow up", groundingWarning: "Retain this warning" },
      relatedSlideIds: ["same"], prepGap: "Preparation\nGAP-TAIL",
    };
    const snapshot = structuredClone({ before, after, qa });
    const html = renderToStaticMarkup(React.createElement(PitchProposalChanges, { before, after, beforeQa: [], afterQa: [qa], isDark: true }));
    expect(html).toContain('data-pitch-proposal-path="blocks.3.content.text"');
    expect(html).toContain("FOURTH-TAIL");
    expect(html).toContain('data-pitch-proposal-verification=""');
    expect(html.match(/manual:source-review/g)).toHaveLength(2);
    expect(html).toContain('data-pitch-proposal-qa=""');
    for (const text of [qa.question, qa.suggestedAnswer.text, qa.prepGap!, "topic-source", "citation-source", "Page 9", "Retain this warning"]) expect(html).toContain(text);
    expect(html).not.toMatch(/<(input|textarea)\b/);
    expect({ before, after, qa }).toEqual(snapshot);
  });

  it("loads complete review messages in every supported editor language", async () => {
    for (const locale of SUPPORTED_LOCALES) {
      await ensureEditorLocale(locale);
      const { sourceEditor, scriptPreview } = getEditorMessages(locale).pitch;
      expect(typeof scriptPreview.title).toBe("string");
      expect(sourceEditor.title(2)).not.toContain("{n}");
      expect(sourceEditor.blockSection(4, "Kind")).not.toMatch(/\{n\}|\{kind\}/);
      for (const key of ["headline", "cell", "quote", "groundingWarnings", "sourceRefs", "openingHook", "transitionToNext"]) expect(sourceEditor.fields[key]).toBeTruthy();
      for (const key of ["open", "viewOpen", "openNotes", "viewNotes", "warningCapacity"]) expect(sourceEditor[key as keyof typeof sourceEditor]).toBeTruthy();
      expect(scriptPreview.qaCapacity).toBeTruthy();
      expect(scriptPreview.acceptWholeSlide).toBeTruthy();
      expect(scriptPreview.deliveryDescription).toBeTruthy();
    }
  });
});
