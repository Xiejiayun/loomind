import { richTextToPlainText, type MindmapDocument } from "./document.js";
import { collectAllTopics } from "./invariants.js";

export interface TopicSearchEntry {
  sheetId: string;
  topicId: string;
  title: string;
  body: string;
}

export interface CrossMapLinkEntry {
  sourceSheetId: string;
  sourceTopicId: string;
  sourceTitle: string;
  targetMapId: string;
  targetTopicId: string;
  label?: string;
}

/**
 * Extracts searchable plain-text records for every topic across all sheets
 * (titles, subtitles, notes, labels, and citation excerpts) for FTS indexing.
 */
export function extractTopicSearchEntries(doc: MindmapDocument, maxEntries = 2000): TopicSearchEntry[] {
  const entries: TopicSearchEntry[] = [];
  for (const sheet of doc.sheets) {
    for (const topic of collectAllTopics(sheet).values()) {
      if (entries.length >= maxEntries) return entries;
      const title = richTextToPlainText(topic.title).trim().slice(0, 240);
      const parts: string[] = [];
      if (topic.subtitle?.trim()) parts.push(topic.subtitle.trim().slice(0, 240));
      if (topic.edgeLabel?.trim()) parts.push(topic.edgeLabel.trim().slice(0, 60));
      if (topic.labels?.length) parts.push(topic.labels.join(" "));
      if (topic.properties?.length) {
        parts.push(topic.properties.map((p) => `${p.key}: ${p.value}`).join(" "));
      }
      if (topic.callout) {
        const calloutText = richTextToPlainText(topic.callout.title).trim();
        if (calloutText) parts.push(calloutText.slice(0, 200));
      }
      if (topic.note?.text.trim()) parts.push(topic.note.text.trim().slice(0, 2000));
      if (topic.provenance?.citations?.length) {
        for (const c of topic.provenance.citations.slice(0, 4)) {
          parts.push([c.sourceName, c.locator, c.quote?.slice(0, 300)].filter(Boolean).join(" "));
        }
      }
      const body = parts.join("\n").slice(0, 4000);
      if (!title && !body) continue;
      entries.push({
        sheetId: sheet.id,
        topicId: topic.id,
        title: title || topic.id,
        body,
      });
    }
  }
  return entries;
}

/**
 * Extracts all cross-map topic references (`href.kind === "mapTopic"`) for backlink indexing.
 */
export function extractCrossMapLinks(doc: MindmapDocument): CrossMapLinkEntry[] {
  const links: CrossMapLinkEntry[] = [];
  const seen = new Set<string>();
  for (const sheet of doc.sheets) {
    for (const topic of collectAllTopics(sheet).values()) {
      if (topic.href?.kind !== "mapTopic") continue;
      const key = `${sheet.id}:${topic.id}:${topic.href.mapId}:${topic.href.target}`;
      if (seen.has(key)) continue;
      seen.add(key);
      links.push({
        sourceSheetId: sheet.id,
        sourceTopicId: topic.id,
        sourceTitle: richTextToPlainText(topic.title).trim().slice(0, 240) || topic.id,
        targetMapId: topic.href.mapId,
        targetTopicId: topic.href.target,
        label: topic.href.label?.trim().slice(0, 120) || undefined,
      });
    }
  }
  return links;
}
