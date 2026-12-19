import { applyThemePatch, getSkeleton, getThemePalette, hasCustomStructurePlugins, type LayoutEngine, type MindmapDocument, type MindmapSheet, type MindmapTopic } from "@loomind/core";

type Options = Parameters<LayoutEngine["prepare"]>[2];
type PlaceLayout = ReturnType<LayoutEngine["prepare"]>;

// Documents emitted by the editor store are immutable. Keep this cache at that
// boundary, rather than changing LayoutEngine's public mutable-input behavior.
function equalValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (a instanceof Set || b instanceof Set) {
    if (!(a instanceof Set) || !(b instanceof Set) || a.size !== b.size) return false;
    for (const item of a) {
      if (!b.has(item)) return false;
    }
    return true;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => equalValue(item, b[i]));
  }
  return equalFields(a, b);
}

function equalFields(a: object, b: object, skip?: ReadonlySet<string>): boolean {
  const first = a as Record<string, unknown>, second = b as Record<string, unknown>;
  let countA = 0;
  for (const key in first) {
    if (!Object.hasOwn(first, key)) continue;
    if (skip && skip.has(key)) continue;
    countA += 1;
    if (!Object.hasOwn(second, key) || !equalValue(first[key], second[key])) return false;
  }
  let countB = 0;
  for (const key in second) {
    if (!Object.hasOwn(second, key)) continue;
    if (skip && skip.has(key)) continue;
    countB += 1;
  }
  return countA === countB;
}

const SKIP_TOPIC = new Set(["children", "note", "href"]);
const SKIP_SHEET = new Set(["title", "rootTopic", "floatingTopics", "summaries", "pitchDeck", "pitchPlan", "intent", "intentProfile"]);
const SKIP_SUMMARY = new Set(["topic"]);
const SKIP_DOC = new Set(["sheets", "assets", "deletedIds"]);
const SKIP_OPTIONS_DIRTY = new Set(["dirtyTopicIds"]);
const SKIP_NOTE_TEXT = new Set(["text"]);
const SKIP_HREF_TARGET = new Set(["target"]);

function sameBadge<T extends object>(a: T | undefined, b: T | undefined, field: keyof T, skipField: ReadonlySet<string>): boolean {
  if (a === b) return true;
  return Boolean(a?.[field]) === Boolean(b?.[field])
    && equalFields(a ?? {}, b ?? {}, skipField);
}

function sameTopics(a: MindmapTopic[], b: MindmapTopic[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!sameTopic(a[i], b[i])) return false;
  }
  return true;
}

function sameTopic(a: MindmapTopic, b: MindmapTopic): boolean {
  return a === b || (equalFields(a, b, SKIP_TOPIC)
    && sameBadge(a.note, b.note, "text", SKIP_NOTE_TEXT) && sameBadge(a.href, b.href, "target", SKIP_HREF_TARGET)
    && sameTopics(a.children, b.children));
}

function sameSheet(a: MindmapSheet, b: MindmapSheet): boolean {
  if (a === b) return true;
  if (!equalFields(a, b, SKIP_SHEET)) return false;
  if (!sameTopic(a.rootTopic, b.rootTopic) || !sameTopics(a.floatingTopics, b.floatingTopics)) return false;
  if (a.summaries.length !== b.summaries.length) return false;
  for (let i = 0; i < a.summaries.length; i++) {
    const summary = a.summaries[i];
    const other = b.summaries[i];
    if (!equalFields(summary, other, SKIP_SUMMARY) || !sameTopic(summary.topic, other.topic)) return false;
  }
  return true;
}

function activeSheet(doc: MindmapDocument): MindmapSheet {
  for (let i = 0; i < doc.sheets.length; i++) {
    if (doc.sheets[i].id === doc.activeSheetId) return doc.sheets[i];
  }
  return doc.sheets[0];
}

function cloneDepthToken(t: ReturnType<typeof getSkeleton>["depth0"]) {
  return { ...t };
}

function snapshotSkeleton(s: ReturnType<typeof getSkeleton>) {
  return {
    ...s,
    depth0: cloneDepthToken(s.depth0),
    depth1: cloneDepthToken(s.depth1),
    depth2Plus: cloneDepthToken(s.depth2Plus),
    ...(s.depth3Plus && { depth3Plus: cloneDepthToken(s.depth3Plus) }),
  };
}

function snapshotPalette(p: ReturnType<typeof getThemePalette>) {
  return { ...p, branches: [...p.branches], ...(p.branchTones && { branchTones: structuredClone(p.branchTones) }) };
}

export function createLayoutPreparer(engine: LayoutEngine) {
  let previous: {
    doc: MindmapDocument;
    options: Options;
    skeletonSnap: ReturnType<typeof snapshotSkeleton>;
    paletteSnap: ReturnType<typeof snapshotPalette>;
    place: PlaceLayout;
  } | undefined;
  return (doc: MindmapDocument, options?: Options): PlaceLayout => {
    const sheet = activeSheet(doc), theme = applyThemePatch(doc.theme, sheet.theme);
    const builtInStructures = !hasCustomStructurePlugins();
    const skeleton = getSkeleton(theme.skeletonId);
    const palette = getThemePalette(theme, options?.appearance);
    // Public palette/skeleton definitions can change in place without changing their IDs;
    // compare against frozen structural snapshots instead of allocating JSON.stringify strings.
    const sameNonDirtyOptions =
      previous?.options === options ||
      equalFields(previous?.options ?? {}, options ?? {}, SKIP_OPTIONS_DIRTY);
    const hasIncrementalDirtyHint = Boolean(
      previous &&
      previous.doc !== doc &&
      options?.dirtyTopicIds &&
      options.dirtyTopicIds.size > 0 &&
      options.dirtyTopicIds.size <= 32,
    );
    const reuse = previous && builtInStructures
      && sameNonDirtyOptions
      && equalValue(previous.skeletonSnap, skeleton)
      && equalValue(previous.paletteSnap, palette)
      && (previous.doc === doc || (
        !hasIncrementalDirtyHint
        && equalFields(previous.doc, doc, SKIP_DOC)
        && sameSheet(activeSheet(previous.doc), sheet)
      ));
    const place = reuse ? previous!.place : engine.prepare(doc, doc.activeSheetId, options);
    previous = builtInStructures
      ? {
          doc,
          options,
          skeletonSnap: reuse ? previous!.skeletonSnap : snapshotSkeleton(skeleton),
          paletteSnap: reuse ? previous!.paletteSnap : snapshotPalette(palette),
          place,
        }
      : undefined;
    return place;
  };
}
