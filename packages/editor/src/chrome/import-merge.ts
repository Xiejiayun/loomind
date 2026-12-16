import {
  collectAllTopics,
  generateId,
  MAX_DOCUMENT_TOPICS,
  MAX_SHEETS_PER_DOCUMENT,
  type InlineAsset,
  type MindmapCommand,
  type MindmapDocument,
  type MindmapSheet,
  type MindmapTopic,
} from "@loomind/core";

function collectExistingEntityIds(doc: MindmapDocument): Set<string> {
  const used = new Set<string>(doc.deletedIds);
  for (const sheet of doc.sheets) {
    used.add(sheet.id);
    const visit = (t: MindmapTopic) => {
      used.add(t.id);
      if (t.callout) used.add(t.callout.id);
      for (const c of t.children) visit(c);
    };
    visit(sheet.rootTopic);
    for (const f of sheet.floatingTopics) visit(f);
    for (const s of sheet.summaries) {
      used.add(s.id);
      visit(s.topic);
    }
    for (const b of sheet.boundaries) used.add(b.id);
    for (const r of sheet.relationships) used.add(r.id);
  }
  for (const resId of Object.keys(doc.assets)) {
    used.add(resId);
  }
  return used;
}

/**
 * Builds an atomic `batch` command that appends all sheets (and referenced inline assets)
 * from `importedDoc` into `currentDoc` with collision-free entity & asset IDs, so users can
 * merge Markdown/OPML/XMind/Office files into an existing map with single-step Undo.
 */
export function buildAppendImportedSheetsBatch(
  currentDoc: MindmapDocument,
  importedDoc: MindmapDocument,
): { batch: Extract<MindmapCommand, { type: "batch" }> } | { error: "SHEET_LIMIT" | "TOPIC_LIMIT" } {
  if (currentDoc.sheets.length + importedDoc.sheets.length > MAX_SHEETS_PER_DOCUMENT) {
    return { error: "SHEET_LIMIT" };
  }

  let currentTopics = 0;
  for (const s of currentDoc.sheets) {
    currentTopics += collectAllTopics(s).size;
  }
  let importedTopics = 0;
  for (const s of importedDoc.sheets) {
    importedTopics += collectAllTopics(s).size;
  }
  if (currentTopics + importedTopics > MAX_DOCUMENT_TOPICS) {
    return { error: "TOPIC_LIMIT" };
  }

  const usedIds = collectExistingEntityIds(currentDoc);
  const existingBySha = new Map<string, string>();
  for (const [resId, asset] of Object.entries(currentDoc.assets)) {
    if (asset.sha256) existingBySha.set(asset.sha256, resId);
  }

  const assetIdMap = new Map<string, string>();
  const newAssets: Record<string, InlineAsset> = {};
  for (const [oldResId, asset] of Object.entries(importedDoc.assets)) {
    const dedupedId = asset.sha256 ? existingBySha.get(asset.sha256) : undefined;
    if (dedupedId) {
      assetIdMap.set(oldResId, dedupedId);
      continue;
    }
    const nextResId = usedIds.has(oldResId) ? generateId("asset", usedIds) : oldResId;
    usedIds.add(nextResId);
    assetIdMap.set(oldResId, nextResId);
    newAssets[nextResId] = { ...asset, resourceId: nextResId };
    if (asset.sha256) existingBySha.set(asset.sha256, nextResId);
  }

  const freshId = (candidate: string, prefix: string): string => {
    const id = !candidate || usedIds.has(candidate) ? generateId(prefix, usedIds) : candidate;
    usedIds.add(id);
    return id;
  };

  const commands: MindmapCommand[] = [];
  let firstAddedSheetId: string | null = null;
  let assetsAttached = false;

  for (const srcSheet of importedDoc.sheets) {
    const topicIdMap = new Map<string, string>();

    const cloneTopicPass1 = (t: MindmapTopic): MindmapTopic => {
      const nextId = freshId(t.id, "t");
      topicIdMap.set(t.id, nextId);
      const nextCallout = t.callout ? { ...t.callout, id: freshId(t.callout.id, "cal") } : undefined;
      const nextImage = t.image
        ? {
            ...t.image,
            resourceId: assetIdMap.get(t.image.resourceId) ?? t.image.resourceId,
          }
        : undefined;
      return {
        ...t,
        id: nextId,
        ...(nextCallout ? { callout: nextCallout } : {}),
        ...(nextImage ? { image: nextImage } : {}),
        children: t.children.map(cloneTopicPass1),
      };
    };

    const remapInternalHref = (t: MindmapTopic): MindmapTopic => {
      const nextHref =
        t.href?.kind === "topic" && topicIdMap.has(t.href.target)
          ? { ...t.href, target: topicIdMap.get(t.href.target)! }
          : t.href;
      return {
        ...t,
        ...(nextHref ? { href: nextHref } : {}),
        children: t.children.map(remapInternalHref),
      };
    };

    const nextSheetId = freshId(srcSheet.id, "sheet");
    if (!firstAddedSheetId) firstAddedSheetId = nextSheetId;

    const pass1Root = cloneTopicPass1(srcSheet.rootTopic);
    const pass1Floating = srcSheet.floatingTopics.map(cloneTopicPass1);
    const pass1Summaries = srcSheet.summaries.map((sum) => ({
      ...sum,
      id: freshId(sum.id, "sum"),
      parentId: topicIdMap.get(sum.parentId) ?? sum.parentId,
      topic: cloneTopicPass1(sum.topic),
    }));

    const nextSheet: MindmapSheet = {
      ...srcSheet,
      id: nextSheetId,
      // Drop sheet-scoped sourceTask/pitchDeck so remapped topic IDs never leave stale bindings
      sourceTask: undefined,
      pitchDeck: undefined,
      pitchPlan: undefined,
      rootTopic: remapInternalHref(pass1Root),
      floatingTopics: pass1Floating.map(remapInternalHref),
      summaries: pass1Summaries.map((sum) => ({
        ...sum,
        parentId: topicIdMap.get(sum.parentId) ?? sum.parentId,
        topic: remapInternalHref(sum.topic),
      })),
      boundaries: srcSheet.boundaries.map((b) => ({
        ...b,
        id: freshId(b.id, "bnd"),
        target:
          b.target.kind === "subtree"
            ? { kind: "subtree", topicId: topicIdMap.get(b.target.topicId) ?? b.target.topicId }
            : {
                ...b.target,
                parentId: topicIdMap.get(b.target.parentId) ?? b.target.parentId,
              },
      })),
      relationships: srcSheet.relationships.map((r) => ({
        ...r,
        id: freshId(r.id, "rel"),
        fromId: topicIdMap.get(r.fromId) ?? r.fromId,
        toId: topicIdMap.get(r.toId) ?? r.toId,
      })),
    };

    const attachAssetsNow = !assetsAttached && Object.keys(newAssets).length > 0;
    if (attachAssetsNow) assetsAttached = true;
    commands.push({
      type: "sheet/add",
      sheet: nextSheet,
      ...(attachAssetsNow ? { assets: newAssets } : {}),
    });
  }

  if (firstAddedSheetId && importedDoc.sheets.length > 1) {
    commands.push({ type: "sheet/switch", sheetId: firstAddedSheetId });
  }

  return {
    batch: {
      type: "batch",
      label: "import-append-sheets",
      commands,
    },
  };
}
