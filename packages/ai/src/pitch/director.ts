import { createDocument, createSheet, createTopic, isChineseLocale, type Locale, type PitchSlideV2 } from "@loomind/core";
import { AiClientError, type AiTransport } from "../protocol.js";
import { generatePitchOutline } from "./actions.js";

export interface PitchDirectorOptions {
  transport: AiTransport;
  slides: PitchSlideV2[];
  audience: string;
  locale: Locale;
  kind: "quick" | "review" | "deep" | "teach" | "explore";
  signal?: AbortSignal;
}

export async function directPitchPresentation({ transport, slides, audience, locale, kind, signal }: PitchDirectorOptions) {
  const visible = slides.flatMap((slide, index) => slide.hidden ? [] : [{ index, slide }]);
  const pages = new Map(visible.map(({ index }, ordinal) => ["page-" + (ordinal + 1), index]));
  const children = [...pages].map(([id, index]) => createTopic(id, slides[index].headline, {
    subtitle: [slides[index].scqaStage, slides[index].archetype].filter(Boolean).join(" · "),
  }));
  const doc = createDocument([createSheet("route", "Pitch", createTopic("presentation", "Pitch", { children }))]);
  const style = { quick: "3 minute briefing", review: "10 minute decision review", deep: "30 minute deep dive",
    teach: "interactive lesson with questions before explanations", explore: "open discussion by branch" }[kind];
  const outline = await generatePitchOutline({
    transport, doc, locale, signal,
    intent: {
      scenario: kind === "teach" ? "teaching_explainer" : kind === "quick" ? "executive_briefing" : "decision_review",
      audience: audience.trim().slice(0, 160), language: locale, groundingMode: "map_only",
      density: kind === "deep" ? "detailed_readahead" : kind === "quick" ? "concise_exec" : "balanced",
      targetSlideCount: Math.max(3, Math.min(visible.length, kind === "quick" ? 4 : kind === "review" ? 12 : 30)),
      goal: "Direct a " + style + ". Each child topic is an existing page. Order them for this audience. Use one exact page-N topic ID per sourceTopicIds entry. In objective give a short spoken cue for that page in the requested language. Never invent facts.",
    },
  });
  const advice = new Map<number, string>();
  for (const suggestion of [...outline.slides].sort((first, second) => first.order - second.order)) {
    for (const id of suggestion.sourceTopicIds) {
      const index = pages.get(id);
      if (index !== undefined && !advice.has(index)) advice.set(index, suggestion.objective);
    }
  }
  if (!advice.size) throw new AiClientError("INVALID_OUTPUT", isChineseLocale(locale)
    ? "AI 没有匹配到可播放的页面，请检查路线或使用离线编排。" : "AI could not match any visible slides. Review the route or use the offline plan.");
  return [...advice].map(([index, cue]) => ({ index, cue }));
}
