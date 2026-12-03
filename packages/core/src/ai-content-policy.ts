export const AI_CONTENT_POLICY = [
  "Use the output language explicitly requested in the current user request for the content it applies to. Otherwise use the language of the current user's question for all generated text, including map content, plans, notes, messages and summaries. Preserve proper names and technical identifiers.",
  "For a shortcut with no written question, keep the language of the selected topic or surrounding map. Do not select a language from the interface, quoted material, JSON keys, or examples. If the language is indeterminate, preserve the supplied terms rather than assuming a default language.",
  "Analyze the user's request and source material. Honor an explicitly requested count or structure; otherwise let distinct ideas and their relationships determine the branches, depth, tasks and plan steps. Do not use a preset count or outline, pad sparse material, or drop relevant ideas to fit a template.",
].join("\n");

export function summarizePromptTopic(prompt: string, fallback: string): string {
  const raw = prompt.replace(/\s+/g, " ").trim();
  if (!raw) return fallback;
  let text = raw.replace(/[?？!！。.,，;；:：\s]+$/u, "").trim();
  const zhPrefix = /^(?:请问|请|帮我|帮忙|能不能|可以|麻烦你?|我想知道|我想了解|我想问|给我)\s*/u;
  const zhVerb = /^(?:分析|梳理|总结|归纳|规划|制定|设计|生成|画|创建|制作|做|列出|整理)(?:一下|一份|一个|一张)?(?:关于)?\s*/u;
  const enPrefix = /^(?:please|can you|could you|would you|help me|i want to|i'd like to|tell me|explain|create|generate|make|draw|build|map|outline|summarize|analyze|break down)\s+/i;
  const enMapIntro = /^(?:a|an|the)\s+(?:mind\s*map|map|outline)\s+(?:of|about|for|on)\s+/i;
  const enQuestion = /^(?:how\s+(?:to|do\s+i|can\s+i|should\s+i)|what\s+(?:is|are))\s+/i;

  let stripped = false;
  for (let i = 0; i < 4; i++) {
    const before = text;
    text = text
      .replace(zhPrefix, "")
      .replace(zhVerb, "")
      .replace(/^(?:一份|一个|一张)?(?:关于)?(?:思维导图|脑图|导图)(?:关于|[:：])?\s*/u, "")
      .replace(enPrefix, "")
      .replace(enMapIntro, "")
      .replace(enQuestion, "")
      .trim();
    if (text === before) break;
    stripped = true;
  }
  if (stripped) {
    text = text.replace(/(?:的)?(?:思维导图|脑图|导图)$/u, "").trim();
  }
  text = text.replace(/^[“"「『《(（]+|[”"」』》)）]+$/gu, "").trim();
  if (stripped && /^[a-z]/.test(text) && /^[A-Z]/.test(raw)) {
    text = text[0].toUpperCase() + text.slice(1);
  }
  const candidate = text.length >= 2 ? text : raw;
  return candidate.length <= 60 ? candidate : `${candidate.slice(0, 59).replace(/[\uD800-\uDBFF]$/u, "").trimEnd()}…`;
}
