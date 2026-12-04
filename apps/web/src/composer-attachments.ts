import { createTopic, generateId, type Locale, type MindmapDocument } from "@mindmap/core";
import { contentFromSource, type PassageSource } from "./source-material.js";

export const MAX_ATTACHMENTS = 4;

export interface SourceAttachment extends PassageSource {
  kind: "source"; title: string; summary?: string;
}
export type ComposerAttachment = SourceAttachment;

export function withAttachments(
  document: MindmapDocument,
  attachments: ComposerAttachment[],
  locale: Locale,
  opts?: { includeProvenance?: boolean },
): MindmapDocument {
  const sheets = document.sheets.map((sheet) => {
    if (sheet.id !== document.activeSheetId) return sheet;
    const root = { ...sheet.rootTopic, children: [...sheet.rootTopic.children] };
    for (const item of attachments) {
      const content = contentFromSource(item, locale, opts);
      if (attachments.length === 1) {
        for (const child of content.children) root.children.push(child);
        if (content.href) root.href = content.href;
      } else root.children.push(createTopic(generateId("topic"), item.origin === "web" ? item.title : item.name, content));
    }
    return { ...sheet, rootTopic: root };
  });
  return { ...document, sheets };
}
