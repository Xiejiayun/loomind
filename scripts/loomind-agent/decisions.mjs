import { isDeepStrictEqual } from "node:util";
import { createStore } from "./storage.mjs";

export const batchLimit = 24;
export const localModes = ["review", "read-only", "direct"];

function selectSheet(document, sheetId = document.activeSheetId) {
  const sheet = document.sheets.find((item) => item.id === sheetId);
  if (!sheet) throw new Error("Unknown sheetId.");
  return sheet;
}

function checkFields(input, output, key) {
  if (Array.isArray(input) && input.length !== output?.length) throw new Error(`Unsupported or truncated ${key}.`);
  if (input && typeof input === "object") {
    if (!output || typeof output !== "object") throw new Error(`Unsupported field: ${key}.`);
    if (Array.isArray(input.citations) && new Set(output.citations?.map((item) => item.id)).size !== input.citations.length) {
      throw new Error(`Expected distinct citation IDs: ${key}.citations.`);
    }
    for (const [field, value] of Object.entries(input)) checkFields(value, output?.[field], `${key}.${field}`);
  } else if (input !== output) {
    if (typeof input === "string" && input.trim() === output) return;
    if (/\.(?:url|sourceUrl)$/.test(key) && typeof input === "string" && URL.canParse(input) && new URL(input).href === output) return;
    throw new Error(`Unsupported or truncated field: ${key}.`);
  }
}

function parseOps(ai, ops) {
  if (!Array.isArray(ops) || !ops.length || ops.length > batchLimit) throw new Error(`Expected 1–${batchLimit} operations.`);
  return ops.map((op, index) => {
    const result = ai.AiSafeCommandSchema.safeParse(op);
    if (!result.success) {
      const issue = result.error.issues[0];
      throw new Error(`Invalid ops[${index}].${issue.path.join(".")}: ${issue.message}`);
    }
    const [parsed] = ai.sanitizeAiSafeCommands([result.data]);
    if (!parsed) throw new Error(`Unsupported operation ${index + 1}.`);
    checkFields(op, parsed, `ops[${index}]`);
    return parsed;
  });
}

function describe(map) {
  const { id, title, revision, version } = map;
  return { id, title, revision, version };
}

export function reviewSummary(item) {
  const { id, status, mapId, baseVersion, revision, version, selected, createdAt } = item;
  return { reviewId: id, status, mapId, baseVersion, revision, version, selected: status === "applied" ? selected : [], createdAt,
    total: item.ops.commands.length, sheetId: item.ops.sheetId, ...(item.readError ? { readError: item.readError } : {}) };
}

export function createLocalDirBackend(dir, { coreMod: core, aiMod: ai }, mode = "review") {
  if (!localModes.includes(mode)) throw new Error("Mode must be review, read-only or direct.");
  const store = createStore(dir, core, mode === "read-only");

  function prepare(map, sheetId, commands, selected) {
    const picks = selected ?? commands.map((_, index) => index);
    if (!Array.isArray(picks) || !picks.length || picks.some((value, index) =>
      !Number.isInteger(value) || value < 0 || value >= commands.length || (index && value <= picks[index - 1]))) {
      throw new Error("Invalid review selection.");
    }
    const sheet = selectSheet(map.document, sheetId);
    const ops = picks.map((index) => commands[index]);
    const items = ai.buildAiProposals(map.document, sheet.id, ops, "zh", "local");
    if (items.length !== ops.length) throw new Error("Missing target, invalid operation or unchanged title. Nothing was written.");
    const seen = new Set();
    for (const { targetTopicId, op } of items) {
      const key = `${targetTopicId}/${op.kind}`;
      if (seen.has(key) && op.kind !== "addChildren") throw new Error(`Combine changes to ${key} in one operation.`);
      seen.add(key);
      if (op.kind === "setProperties") {
        const properties = core.findTopicLocation(sheet, targetTopicId).topic.properties ?? [];
        const keys = op.properties.map((prop) => prop.key.toLowerCase());
        if (keys.length !== new Set(keys).size || new Set([...keys, ...properties.map((prop) => prop.key.toLowerCase())]).size > 8) {
          throw new Error("Expected at most eight distinct properties on the topic.");
        }
      }
    }
    const plan = ai.prepareAiProposalsBatch(map.document, items, "local-review", "zh");
    for (const group of plan.groups) {
      if (group.blocked.length || group.commands.length < group.items.length || group.report.editNotice) {
        throw new Error("The changes conflict or have no effect. Read the current map and split dependent edits.");
      }
      let before = group.before;
      for (const [index, command] of group.commands.entries()) {
        const next = index === group.commands.length - 1 ? group.proposed : core.applyMindmapCommand(before, command).nextDoc;
        if (isDeepStrictEqual(before, next)) throw new Error(`Operation ${command.type} makes no change.`);
        before = next;
      }
    }
    const adapter = new core.LocalImmerSyncAdapter(map.document);
    const report = ai.applyPreparedAiProposalsBatch(adapter, plan);
    const after = adapter.getDocument();
    if (report.recoveryRequired || report.outcomes.length !== picks.length || report.outcomes.some((result) => result.status !== "accepted") ||
      !report.appliedCount || isDeepStrictEqual(map.document, after)) throw new Error("Changes could not be applied in full.");
    core.importLoomindBackup(JSON.stringify(after));
    return { after, selected: picks, appliedCount: report.appliedCount };
  }

  function preview(mapId, sheetId, reviewId, selected) {
    const map = store.read(mapId);
    const item = reviewId ? store.review(reviewId) : null;
    if (item && item.mapId !== mapId) throw new Error("Review belongs to another map.");
    const sheet = selectSheet(map.document, item && map.document.sheets.some((entry) => entry.id === item.ops.sheetId) ? item.ops.sheetId : sheetId);
    const delivery = core.createDeliverableSnapshot(map.document, { mapId, sheetId: sheet.id });
    const base = {
      ...describe(map), sheetId: sheet.id, sheets: map.document.sheets.map(({ id, title }) => ({ id, title })),
      fingerprint: delivery.fingerprint, canRestore: Boolean(map.lastChange),
      current: visual(core, map.document, sheet.id), review: item && reviewSummary(item),
    };
    if (!item || !["pending", "prepared"].includes(item.status)) return { view: base };
    const { commands } = item.ops;
    const proposals = ai.buildAiProposals(map.document, sheet.id, commands, "zh", "local");
    const changes = proposals.map(({ title, targetTitle, targetTopicId, beforeText, afterText, op, citationChanges }) => ({
      title: op.kind === "setProvenance" ? `更新「${targetTitle}」的来源与引用` : title,
      targetTitle, targetTopicId, beforeText, afterText, op, citationChanges,
    }));
    if (item.status === "prepared") {
      const after = core.importLoomindBackup(item.prepared);
      return { view: { ...base, changes, selected: item.selected, proposed: visual(core, after, sheet.id) }, plan: { prepared: item.prepared } };
    }
    if (Array.isArray(selected) && !selected.length) return { view: { ...base, changes, selected: [] } };
    const plan = prepare(map, sheet.id, commands, selected);
    return { view: { ...base, changes, selected: plan.selected, proposed: visual(core, plan.after, sheet.id) }, plan };
  }

  function markReviewed(mapId, baseVersion, sheetId, topicId) {
    const map = store.requireCurrent(mapId, baseVersion);
    const sheet = selectSheet(map.document, sheetId);
    const binding = core.createTopicEvidenceBinding(sheet, topicId, { kind: "reviewed" });
    if (!binding) throw new Error("Cannot verify this topic without distinct citations.");
    core.findTopicLocation(sheet, topicId).topic.provenance.evidenceBinding = binding;
    return describe(store.commit(mapId, baseVersion, map.document, "evidence"));
  }

  return {
    mode, store, preview, markReviewed,
    listMaps: () => store.list(),
    async readMap(mapId) {
      const map = store.read(mapId);
      return { ...describe(map), document: map.document, outline: ai.serializeAiContext(map.document, map.document.activeSheetId, null) };
    },
    async createMap(input) {
      const title = input.title?.trim();
      if (!title) throw new Error("A map title is required.");
      const markdown = input.outlineMarkdown?.trim();
      const doc = markdown ? core.importFromMarkdown(/^#\s+/.test(markdown) ? markdown : `# ${title}\n${markdown}`)
        : core.createDocument([core.createSheet("sheet-1", title, core.createTopic("root", title))]);
      if (input.structure) doc.sheets[0].structure = core.MindmapStructureSchema.parse(input.structure);
      doc.sheets[0].title = title;
      return describe(store.create(doc));
    },
    propose({ mapId, baseVersion, sheetId, ops }) {
      if (mode === "read-only") throw new Error("This directory is read-only.");
      const map = store.requireCurrent(mapId, baseVersion);
      const commands = parseOps(ai, ops);
      const sheet = selectSheet(map.document, sheetId);
      prepare(map, sheet.id, commands);
      return store.propose(map, { commands, sheetId: sheet.id });
    },
    async applyCommands(mapId, ops, baseVersion, sheetId) {
      if (mode !== "direct") throw new Error("Direct edits are disabled. Use loomind_propose_changes for human review.");
      const map = store.requireCurrent(mapId, baseVersion);
      const plan = prepare(map, sheetId, parseOps(ai, ops));
      const result = store.commit(mapId, baseVersion, plan.after, "direct");
      return { ...describe(result), appliedCount: plan.appliedCount, summary: `Applied ${plan.selected.length} operations locally.` };
    },
    restore(mapId, baseVersion) {
      const current = store.requireCurrent(mapId, baseVersion);
      return describe(store.commit(mapId, baseVersion, store.previous(current), "restore"));
    },
    async searchKnowledge(query, limit = 20) {
      const needle = query.trim().toLowerCase();
      const results = [];
      const skipped = [];
      for (const item of store.list()) {
        if (item.error) { skipped.push(item); continue; }
        const { document } = store.read(item.id);
        const text = [item.title, ...document.sheets.map((sheet) => core.exportToMarkdown(document, sheet.id))].join("\n");
        const offset = text.toLowerCase().indexOf(needle);
        if (offset !== -1) results.push({ mapId: item.id, mapTitle: item.title, snippet: text.slice(Math.max(0, offset - 80), offset + 160) });
        if (results.length >= limit) break;
      }
      return { results, skipped };
    },
  };
}

function visual(core, document, sheetId) {
  const sheet = selectSheet(document, sheetId);
  const topics = core.collectAllTopics(sheet);
  const states = core.getSheetEvidenceStates(sheet);
  const layout = new core.LayoutEngine(new core.HeadlessTextMeasurer()).compute(document, sheetId, { appearance: "light" });
  const svg = core.serializeToSvg(document, { sheetId, layout, transparentBg: true, embedImages: true, externalImages: "omit" });
  const nodes = [...topics.values()].map((topic) => ({
    id: topic.id, title: core.richTextToPlainText(topic.title), children: topic.children.map((child) => child.id),
    box: layout.nodes.get(topic.id)?.box, ...states.get(topic.id), required: core.isTopicEvidenceRequired(topic),
    citations: topic.provenance?.citations ?? [], sources: topic.provenance?.evidenceBinding?.sources,
    reviewedAt: topic.provenance?.evidenceBinding?.reviewedAt, origin: topic.provenance?.origin,
    note: topic.note?.text, properties: topic.properties, task: topic.task, labels: topic.labels, subtitle: topic.subtitle,
    structure: topic.structure, image: topic.image && { alt: topic.image.alt,
      url: document.assets[topic.image.resourceId]?.externalUrl?.startsWith("https://") ? document.assets[topic.image.resourceId].externalUrl : undefined },
  }));
  return { nodes, svg, rootId: sheet.rootTopic.id, structure: sheet.structure,
    bounds: { x: Math.floor(layout.bounds.x - 48), y: Math.floor(layout.bounds.y - 48),
      width: Math.ceil(layout.bounds.width + 96), height: Math.ceil(layout.bounds.height + 96) },
    coverage: core.getBriefEvidenceReport(sheet).coverage };
}
