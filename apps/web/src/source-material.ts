import { createDocument, createSheet, createTopic, generateId, type Locale } from "@mindmap/core";
import { getWebMessages } from "./i18n.js";
import { reportSourceProgress, yieldSourceRead, type SourceReadOptions } from "./source-read.js";

const marker = /^\s*(?:#{1,6}\s+|[-*+•]\s+|\d+[.)]\s+|\d+、\s*)/u;

export interface SourcePassage { title: string; quote: string; firstLine: number; lastLine: number }
export type CitedPassage = SourcePassage & { page?: number; paragraph?: number };
export interface PassageSource { origin: "text" | "pdf" | "web"; name: string; address: string; passages: CitedPassage[] }

export function passageLocation(passage: CitedPassage, locale: Locale) {
  const messages = getWebMessages(locale).source;
  if (passage.paragraph) return messages.paragraph(passage.paragraph);
  return passage.page ? messages.page(passage.page) : messages.lines(passage.firstLine, passage.lastLine);
}

function passageTitle(text: string) {
  if (text.length <= 72) return text;
  const prefix: string[] = [];
  for (const character of text) {
    if (prefix.length === 72) return `${prefix.slice(0, 71).join("")}…`;
    prefix.push(character);
  }
  return text;
}

export function webpagePassages(paragraphs: string[]): CitedPassage[] {
  return paragraphs.map((quote, index) => ({ title: passageTitle(quote), quote, paragraph: index + 1, firstLine: 1, lastLine: 1 }));
}

function* parseSourcePassages(text: string): Generator<number, SourcePassage[]> {
  const passages: SourcePassage[] = [];
  let lines: string[] = [];
  let firstLine = 0;
  function flush() {
    if (!lines.length) return;
    const quote = lines.join("\n");
    const first = lines[0].trim().replace(marker, "").trim() || lines[0].trim();
    passages.push({ title: passageTitle(first), quote, firstLine, lastLine: firstLine + lines.length - 1 });
    lines = [];
  }
  function addLine(line: string, number: number) {
    if (!line.trim()) { flush(); return; }
    if (marker.test(line)) flush();
    if (!lines.length) firstLine = number;
    lines.push(line);
  }
  let lineStart = 0;
  let lineNumber = 1;
  let checkpoint = 65_536;
  // Scan in bounded chunks, including a single very long line. Slices only occur at
  // line endings, preserving Unicode and the source's original line numbering.
  for (let index = 0; index < text.length; index++) {
    const character = text.charCodeAt(index);
    if (character === 10 || character === 13) {
      addLine(text.slice(lineStart, index), lineNumber++);
      if (character === 13 && text.charCodeAt(index + 1) === 10) index++;
      lineStart = index + 1;
    }
    if (index >= checkpoint) { yield index; checkpoint = index + 65_536; }
  }
  addLine(text.slice(lineStart), lineNumber);
  flush();
  return passages;
}

export function sourcePassages(text: string, _locale?: Locale): SourcePassage[] {
  const parser = parseSourcePassages(text);
  let step = parser.next();
  while (!step.done) step = parser.next();
  return step.value;
}

export async function sourcePassagesAsync(text: string, options: SourceReadOptions = {}): Promise<SourcePassage[]> {
  reportSourceProgress(options, { phase: "text", completed: 0, total: text.length });
  const parser = parseSourcePassages(text);
  for (;;) {
    options.signal?.throwIfAborted();
    const step = parser.next();
    reportSourceProgress(options, { phase: "text", completed: step.done ? text.length : step.value, total: text.length });
    if (step.done) return step.value;
    await yieldSourceRead(options.signal);
  }
}

export function sourceAddress(value: string, locale: Locale) {
  if (!value.trim()) return undefined;
  const url = URL.canParse(value.trim()) ? new URL(value.trim()) : undefined;
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.href.length > 2048) {
    throw new Error(getWebMessages(locale).source.invalidUrl);
  }
  return url.href;
}

export function documentFromSource(name: string, text: string, address: string, locale: Locale) {
  const messages = getWebMessages(locale).source;
  const title = name.trim();
  if (!title || title.length > 120) throw new Error(messages.invalidName);
  const content = contentFromSource({ origin: "text", name: title, address, passages: sourcePassages(text, locale) }, locale);
  const root = createTopic(generateId("topic"), title, content);
  return createDocument([createSheet(generateId("sheet"), title, root)]);
}

export function contentFromSource(
  { origin, name, address, passages }: PassageSource,
  locale: Locale,
  opts?: { includeProvenance?: boolean },
) {
  const messages = getWebMessages(locale).source;
  if (!passages.length) throw new Error(messages.empty);
  const url = origin === "web" ? undefined : sourceAddress(address, locale);
  const href = url ? { kind: "url" as const, target: url } : undefined;
  const webSafeUrl = origin === "web" && opts?.includeProvenance ? sourceAddress(address, locale) : undefined;
  const children = passages.map((passage, idx) => {
    const lines = origin === "text" ? messages.lines(passage.firstLine, passage.lastLine) : undefined;
    const citation = origin === "web" ? "" : [name, lines, url].filter(Boolean).join(" · ");
    const text = citation ? `${citation}\n\n${passage.quote}` : passage.quote;
    const provenance = opts?.includeProvenance
      ? {
          origin: "source" as const,
          citations: [
            {
              id: `src-${idx + 1}`,
              sourceName: name.slice(0, 200),
              sourceKind: origin,
              locator: passage.page
                ? `p.${passage.page}`
                : passage.paragraph
                  ? `§${passage.paragraph}`
                  : passage.firstLine === passage.lastLine
                    ? `L${passage.firstLine}`
                    : `L${passage.firstLine}-${passage.lastLine}`,
              quote: passage.quote.slice(0, 2000),
              ...((url ?? webSafeUrl) ? { url: url ?? webSafeUrl } : {}),
              ...(passage.page ? { page: passage.page } : {}),
              ...(passage.paragraph ? { paragraph: passage.paragraph } : {}),
              ...(origin === "text" ? { firstLine: passage.firstLine, lastLine: passage.lastLine } : {}),
            },
          ],
        }
      : undefined;
    return createTopic(generateId("topic"), passage.title, {
      note: { format: "markdown", text },
      ...(href ? { href } : {}),
      ...(provenance ? { provenance } : {}),
    });
  });
  return { children, ...(href ? { href } : {}) };
}
