import type { MindmapDocument } from "../model/document.js";
import { collectAllTopics, validateDocumentInvariants } from "../model/invariants.js";
import { safeParseMindmapDocument } from "../model/schema.js";

export function importLoomindBackup(text: string): MindmapDocument {
  const parsed = safeParseMindmapDocument(JSON.parse(text));
  if (!parsed.success) throw new Error(parsed.error.message);
  const document = parsed.data;
  const [violation] = validateDocumentInvariants(document);
  if (violation) throw new Error(violation.message);
  for (const sheet of document.sheets) {
    for (const topic of collectAllTopics(sheet).values()) {
      if (topic.image && !Object.hasOwn(document.assets, topic.image.resourceId)) {
        throw new Error(`Missing image: ${topic.image.resourceId}`);
      }
    }
    if (sheet.pitchDeck) {
      for (const slide of sheet.pitchDeck.slides) {
        for (const block of slide.blocks) {
          if (
            block.kind === "visual-media" &&
            block.mediaKind === "image" &&
            block.resourceId &&
            !Object.hasOwn(document.assets, block.resourceId)
          ) {
            throw new Error(`Missing image: ${block.resourceId}`);
          } else if (block.kind === "cards") {
            for (const item of block.items) {
              if (item.imageResourceId && !Object.hasOwn(document.assets, item.imageResourceId)) {
                throw new Error(`Missing image: ${item.imageResourceId}`);
              }
            }
          }
        }
      }
    }
  }
  return document;
}
