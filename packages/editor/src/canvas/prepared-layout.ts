import { getSkeleton, getThemePalette, hasCustomStructurePlugins, type LayoutEngine, type MindmapDocument, type MindmapSheet, type MindmapTopic } from "@loomind/core";

type Options = Parameters<LayoutEngine["prepare"]>[2];
type PlaceLayout = ReturnType<LayoutEngine["prepare"]>;

// Documents emitted by the editor store are immutable. Keep this cache at that
// boundary, rather than changing LayoutEngine's public mutable-input behavior.
function equalValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => equalValue(item, b[i]));
  }
  return equalFields(a, b);
}

function equalFields(a: object, b: object, skip: readonly string[] = []): boolean {
  const first = a as Record<string, unknown>, second = b as Record<string, unknown>;
  const keys = Object.keys(first).filter((key) => !skip.includes(key));
  return keys.length === Object.keys(second).filter((key) => !skip.includes(key)).length
    && keys.every((key) => Object.hasOwn(second, key) && equalValue(first[key], second[key]));
}

function sameBadge<T extends object>(a: T | undefined, b: T | undefined, field: keyof T): boolean {
  if (a === b) return true;
  return Boolean(a?.[field]) === Boolean(b?.[field])
    && equalFields(a ?? {}, b ?? {}, [String(field)]);
}

function sameTopics(a: MindmapTopic[], b: MindmapTopic[]): boolean {
  return a === b || (a.length === b.length && a.every((topic, index) => sameTopic(topic, b[index])));
}

function sameTopic(a: MindmapTopic, b: MindmapTopic): boolean {
  return a === b || (equalFields(a, b, ["children", "note", "href"])
    && sameBadge(a.note, b.note, "text") && sameBadge(a.href, b.href, "target")
    && sameTopics(a.children, b.children));
}

function sameSheet(a: MindmapSheet, b: MindmapSheet): boolean {
  return a === b || (equalFields(a, b, ["title", "rootTopic", "floatingTopics", "summaries", "pitchDeck", "pitchPlan", "intent", "intentProfile"])
    && sameTopic(a.rootTopic, b.rootTopic) && sameTopics(a.floatingTopics, b.floatingTopics)
    && a.summaries.length === b.summaries.length && a.summaries.every((summary, index) => {
      const other = b.summaries[index];
      return equalFields(summary, other, ["topic"]) && sameTopic(summary.topic, other.topic);
    }));
}

function activeSheet(doc: MindmapDocument): MindmapSheet {
  return doc.sheets.find((sheet) => sheet.id === doc.activeSheetId) ?? doc.sheets[0];
}

export function createLayoutPreparer(engine: LayoutEngine) {
  let previous: { doc: MindmapDocument; options: Options; styleSignature: string; place: PlaceLayout } | undefined;
  return (doc: MindmapDocument, options?: Options): PlaceLayout => {
    const sheet = activeSheet(doc), theme = { ...doc.theme, ...sheet.theme };
    const builtInStructures = !hasCustomStructurePlugins();
    // Public palette/skeleton definitions can change without changing their IDs.
    const styleSignature = JSON.stringify([getSkeleton(theme.skeletonId), getThemePalette(theme, options?.appearance)]);
    // Assets contain image bytes; geometry uses the dimensions on each topic.
    // Compare every other field by default so new layout inputs invalidate safely.
    // A custom structure receives the complete topic/sheet, including metadata.
    const reuse = previous && builtInStructures && previous.styleSignature === styleSignature
      && equalValue(previous.options, options)
      && equalFields(previous.doc, doc, ["sheets", "assets", "deletedIds"])
      && sameSheet(activeSheet(previous.doc), sheet);
    const place = reuse ? previous!.place : engine.prepare(doc, doc.activeSheetId, options);
    previous = builtInStructures ? { doc, options, styleSignature, place } : undefined;
    return place;
  };
}
