import {
  applyThemePatch,
  findTopicLocation,
  createTopicEvidenceBinding,
  getTopicEvidenceHashes,
  getLocale,
  isChineseLocale,
  LocalImmerSyncAdapter,
  richTextToPlainText,
  type Locale,
  type MindmapDocument,
  type MindmapCommand,
  type MindmapSheet,
  type ApplyCommandOptions,
  type EvidenceSourceRef,
  type MindmapTaskStatus,
  type SheetSourceTask,
  type SyncAdapter,
  type TopicCitation,
  type TopicOrigin,
} from "@loomind/core";
import {
  isValidPalette,
  isValidSkeleton,
  isValidStructure,
  sanitizeAiSafeCommands,
  type AiSafeCommand,
} from "./protocol.js";
import { applyAiCommandsDetailed, type ApplyAiCommandsReport } from "./actions.js";

export type AiProposalKind = "add" | "modify" | "restyle" | "arrange";

export type AiProposalStatus = "pending" | "accepted" | "rejected" | "stale" | "conflict";
export type AiProposalIssue = "missing_precondition" | "target_missing" | "context_changed" |
  "fields_changed" | "dependency_changed" | "preflight_failed" | "apply_failed" | "changed_after_apply";

export interface AiProposalPrecondition {
  version: 1;
  /** Canonical values, not an authorization token or a whole-document version. */
  parentPath: string;
  fields: string;
}

export interface AiProposalOutcome {
  id: string;
  status: "accepted" | "stale" | "conflict";
  reason?: AiProposalIssue;
  appliedState?: AiProposalPrecondition;
}

export interface ApplyAiProposalsReport extends ApplyAiCommandsReport {
  outcomes: AiProposalOutcome[];
  recoveryRequired: boolean;
  /** Retained for explicit inspection/export after a host adapter fails; never automatically restored. */
  recoverySnapshots: Array<{ proposalIds: string[]; before: MindmapDocument; proposed: MindmapDocument }>;
}

export interface AiProposalPreviewChild {
  title: string;
  subtitle?: string;
  labels?: string[];
  task?: MindmapTaskStatus;
  origin?: TopicOrigin;
  citations?: TopicCitation[];
}

export interface AiProposalItem {
  id: string;
  sheetId: string;
  kind: AiProposalKind;
  targetTopicId: string;
  targetTitle: string;
  title: string;
  detail?: string;
  beforeText?: string;
  afterText?: string;
  previewItems?: AiProposalPreviewChild[];
  op: AiSafeCommand;
  status: AiProposalStatus;
  precondition?: AiProposalPrecondition;
  reviewReason?: AiProposalIssue;
  acceptedState?: AiProposalPrecondition;
  /** Source-task identity at generation time; never contains task credentials or passages. */
  sourceTask?: SheetSourceTask;
  citationChanges?: { added: TopicCitation[]; removed: TopicCitation[] };
  /** Supplied only by the canonical source-task resolver, not by model output. */
  evidenceSources?: EvidenceSourceRef[];
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)));
    }
    return item;
  }) ?? "null";
}

function proposalSnapshot(doc: MindmapDocument, sheetId: string, op: AiSafeCommand): AiProposalPrecondition | null {
  const sheet = doc.sheets.find((candidate) => candidate.id === sheetId);
  if (!sheet) return null;
  const topicId = op.kind === "setStyle" ? sheet.rootTopic.id : op.targetTopicId;
  const loc = findTopicLocation(sheet, topicId);
  if (!loc) return null;
  const path: unknown[] = [];
  let parent = loc.parent;
  while (parent) {
    path.push({ id: parent.id, title: richTextToPlainText(parent.title), subtitle: parent.subtitle });
    parent = findTopicLocation(sheet, parent.id)?.parent ?? null;
  }
  // Floating and summary roots have no parent; retain their container identity too.
  const rootKind = loc.isSummaryRoot ? "summary" : loc.isFloatingRoot ? "floating" : "tree";
  const topic = loc.topic;
  let fields: unknown;
  switch (op.kind) {
    case "setTitle": fields = { title: topic.title }; break;
    case "setNote": fields = { title: topic.title, note: topic.note }; break;
    case "setImage": fields = { title: topic.title, image: topic.image }; break;
    case "setProperties": fields = { title: topic.title, properties: topic.properties }; break;
    case "setProvenance": {
      const hashes = getTopicEvidenceHashes(sheet, topicId);
      fields = { semanticContent: hashes?.contentHash, semanticContext: hashes?.contextHash, provenance: topic.provenance };
      break;
    }
    case "addChildren": fields = { title: topic.title, children: topic.children.map((child) => child.id) }; break;
    case "setSummary": fields = {
      title: topic.title, children: topic.children.map((child) => ({ id: child.id, title: child.title })),
      summaries: sheet.summaries.filter((summary) => summary.parentId === topicId),
    }; break;
    case "setBoundary": fields = { title: topic.title, boundaries: relevantBoundaries(sheet, topicId) }; break;
    case "setBranchStructure": fields = { structure: topic.structure }; break;
    case "arrangeRootBranches": fields = {
      structure: sheet.structure, direction: sheet.direction,
      children: topic.children.map((child) => ({ id: child.id, direction: child.direction, manualOffset: child.manualOffset })),
      summaries: sheet.summaries.filter((summary) => summary.parentId === topicId),
      boundaries: relevantBoundaries(sheet, topicId),
    }; break;
    case "setStyle": {
      const effectiveTheme = applyThemePatch(doc.theme, sheet.theme);
      fields = {
        ...(op.structure ? { structure: sheet.structure, direction: sheet.direction } : {}),
        ...(op.paletteId ? { paletteId: effectiveTheme.paletteId } : {}),
        ...(op.skeletonId ? { skeletonId: effectiveTheme.skeletonId } : {}),
      };
      break;
    }
  }
  return { version: 1, parentPath: canonical({ rootKind, path }), fields: canonical(fields) };
}

function relevantBoundaries(sheet: MindmapSheet, topicId: string) {
  return sheet.boundaries.filter((boundary) => boundary.target.kind === "subtree"
    ? boundary.target.topicId === topicId : boundary.target.parentId === topicId);
}

function proposalSourceTaskIssue(doc: MindmapDocument, item: AiProposalItem): AiProposalIssue | undefined {
  const current = doc.sheets.find((sheet) => sheet.id === item.sheetId)?.sourceTask;
  if (!item.sourceTask) return current ? "missing_precondition" : undefined;
  if (!current || item.sourceTask.version !== current.version || item.sourceTask.taskId !== current.taskId ||
    item.sourceTask.selectionHash !== current.selectionHash || item.sourceTask.mode !== current.mode) return "context_changed";
  return undefined;
}

/** Compares task identity, touched fields and parent context. Unrelated edits remain reviewable. */
export function inspectAiProposal(doc: MindmapDocument, item: AiProposalItem): {
  status: "pending" | "stale" | "conflict"; reason?: AiProposalIssue;
} {
  if (!item.precondition || item.precondition.version !== 1) return { status: "stale", reason: "missing_precondition" };
  const current = proposalSnapshot(doc, item.sheetId, item.op);
  if (!current) return { status: "conflict", reason: "target_missing" };
  const sourceTaskIssue = proposalSourceTaskIssue(doc, item);
  if (sourceTaskIssue) return { status: "stale", reason: sourceTaskIssue };
  if (current.parentPath !== item.precondition.parentPath) return { status: "stale", reason: "context_changed" };
  if (current.fields !== item.precondition.fields) return { status: "stale", reason: "fields_changed" };
  return { status: "pending" };
}

export function refreshAiProposalStatuses(doc: MindmapDocument, items: readonly AiProposalItem[]): AiProposalItem[] {
  return items.map((item) => {
    if (item.status === "rejected") return item;
    if (item.status === "accepted") {
      // Accepted history must stay blocked after a task switch, including if that task
      // is later restored. Turning it pending again would replay additions.
      if (!proposalSourceTaskIssue(doc, item) && (!item.acceptedState ||
        canonical(proposalSnapshot(doc, item.sheetId, item.op)) === canonical(item.acceptedState))) return item;
      return { ...item, status: "conflict", reviewReason: "changed_after_apply" };
    }
    // A failed host application must stay blocked until explicitly rejected/regenerated.
    if (item.reviewReason === "apply_failed" || item.reviewReason === "changed_after_apply") return item;
    const result = inspectAiProposal(doc, item);
    return result.status === item.status && result.reason === item.reviewReason ? item : {
      ...item, status: result.status, reviewReason: result.reason,
    };
  });
}

function citationDiff(before: TopicCitation[], after: TopicCitation[]) {
  const previous = new Set(before.map(canonical));
  const next = new Set(after.map(canonical));
  return { added: after.filter((citation) => !previous.has(canonical(citation))),
    removed: before.filter((citation) => !next.has(canonical(citation))) };
}

/**
 * Converts validated AI safe commands into reviewable branch-level spatial proposals
 * without mutating the document until explicitly accepted by the user.
 */
export function buildAiProposals(
  doc: MindmapDocument,
  sheetId: string,
  ops: AiSafeCommand[],
  locale: Locale = getLocale(),
  batchPrefix = `prop-${Date.now().toString(36)}`,
  evidenceSources?: readonly EvidenceSourceRef[],
): AiProposalItem[] {
  const isEn = !isChineseLocale(locale);
  const sheet = doc.sheets.find((s) => s.id === sheetId);
  if (!sheet) return [];

  const proposals: AiProposalItem[] = [];
  let idx = 0;

  for (const op of sanitizeAiSafeCommands(ops)) {
    idx += 1;
    const id = `${batchPrefix}-${idx}`;

    switch (op.kind) {
      case "addChildren": {
        const loc = findTopicLocation(sheet, op.targetTopicId);
        if (!loc) break;
        const targetTitle = richTextToPlainText(loc.topic.title) || (isEn ? "Topic" : "节点");
        const items = op.items.slice(0, 10).map((item) => ({
          title: item.title.trim(),
          subtitle: item.subtitle?.trim() || undefined,
          labels: item.labels,
          task: typeof item.task === "string" ? item.task : item.task?.status,
          origin: item.origin,
          citations: item.citations,
        }));
        proposals.push({
          id,
          sheetId,
          kind: "add",
          targetTopicId: op.targetTopicId,
          targetTitle,
          title: isEn
            ? `Add ${items.length} ${items.length === 1 ? "child" : "children"} under "${targetTitle}"`
            : `在「${targetTitle}」下新增 ${items.length} 个子节点`,
          detail: items.slice(0, 3).map((item) => item.title).join(" · ") + (items.length > 3 ? "…" : ""),
          previewItems: items,
          op,
          status: "pending",
        });
        break;
      }
      case "setTitle": {
        const loc = findTopicLocation(sheet, op.targetTopicId);
        if (!loc) break;
        const currentTitle = richTextToPlainText(loc.topic.title);
        if (currentTitle === op.title) break;
        proposals.push({
          id,
          sheetId,
          kind: "modify",
          targetTopicId: op.targetTopicId,
          targetTitle: currentTitle || (isEn ? "Topic" : "节点"),
          title: isEn ? `Rename "${currentTitle}"` : `重命名「${currentTitle}」`,
          beforeText: currentTitle,
          afterText: op.title,
          op,
          status: "pending",
        });
        break;
      }
      case "setNote": {
        const loc = findTopicLocation(sheet, op.targetTopicId);
        if (!loc) break;
        const targetTitle = richTextToPlainText(loc.topic.title) || (isEn ? "Topic" : "节点");
        proposals.push({
          id,
          sheetId,
          kind: "modify",
          targetTopicId: op.targetTopicId,
          targetTitle,
          title: isEn ? `Update note on "${targetTitle}"` : `更新「${targetTitle}」的备注`,
          beforeText: loc.topic.note?.text.slice(0, 160),
          afterText: op.markdown.trim().slice(0, 240),
          op,
          status: "pending",
        });
        break;
      }
      case "setSummary": {
        const loc = findTopicLocation(sheet, op.targetTopicId);
        if (!loc || loc.topic.children.length === 0) break;
        const targetTitle = richTextToPlainText(loc.topic.title) || (isEn ? "Topic" : "节点");
        proposals.push({
          id,
          sheetId,
          kind: "modify",
          targetTopicId: op.targetTopicId,
          targetTitle,
          title: isEn ? `Add summary to "${targetTitle}"` : `为「${targetTitle}」添加概要`,
          afterText: op.title.trim(),
          op,
          status: "pending",
        });
        break;
      }
      case "setBoundary": {
        const loc = findTopicLocation(sheet, op.targetTopicId);
        if (!loc) break;
        const targetTitle = richTextToPlainText(loc.topic.title) || (isEn ? "Topic" : "节点");
        proposals.push({
          id,
          sheetId,
          kind: "modify",
          targetTopicId: op.targetTopicId,
          targetTitle,
          title: isEn ? `Group "${targetTitle}" in boundary` : `为「${targetTitle}」添加聚类外框`,
          afterText: op.title.trim(),
          op,
          status: "pending",
        });
        break;
      }
      case "setImage": {
        const loc = findTopicLocation(sheet, op.targetTopicId);
        if (!loc) break;
        const targetTitle = richTextToPlainText(loc.topic.title) || (isEn ? "Topic" : "节点");
        proposals.push({
          id,
          sheetId,
          kind: "modify",
          targetTopicId: op.targetTopicId,
          targetTitle,
          title: isEn ? `Attach image to "${targetTitle}"` : `为「${targetTitle}」配上实景图片`,
          detail: op.image.alt || op.image.url,
          op,
          status: "pending",
        });
        break;
      }
      case "setProvenance": {
        const loc = findTopicLocation(sheet, op.targetTopicId);
        if (!loc) break;
        const targetTitle = richTextToPlainText(loc.topic.title) || (isEn ? "Topic" : "节点");
        proposals.push({
          id,
          sheetId,
          kind: "modify",
          targetTopicId: op.targetTopicId,
          targetTitle,
          title: isEn ? `Attach evidence to "${targetTitle}"` : `为「${targetTitle}」补充来源溯源`,
          detail: op.citations?.map((c) => c.sourceName).slice(0, 2).join(" · "),
          op,
          status: "pending",
        });
        break;
      }
      case "setProperties": {
        const loc = findTopicLocation(sheet, op.targetTopicId);
        if (!loc) break;
        const targetTitle = richTextToPlainText(loc.topic.title) || (isEn ? "Topic" : "节点");
        const beforeSummary = (loc.topic.properties ?? [])
          .slice(0, 3)
          .map((p) => `${p.key}: ${p.value}`)
          .join(" · ");
        const afterSummary = op.properties
          .slice(0, 4)
          .map((p) => `${p.key}: ${p.value}`)
          .join(" · ");
        proposals.push({
          id,
          sheetId,
          kind: "modify",
          targetTopicId: op.targetTopicId,
          targetTitle,
          title: isEn ? `Update metrics/properties on "${targetTitle}"` : `更新「${targetTitle}」的指标属性`,
          ...(beforeSummary ? { beforeText: beforeSummary } : {}),
          afterText: afterSummary,
          detail: afterSummary,
          op,
          status: "pending",
        });
        break;
      }
      case "setBranchStructure": {
        const loc = findTopicLocation(sheet, op.targetTopicId);
        if (!loc || !isValidStructure(op.structure)) break;
        const targetTitle = richTextToPlainText(loc.topic.title) || (isEn ? "Topic" : "节点");
        proposals.push({
          id,
          sheetId,
          kind: "restyle",
          targetTopicId: op.targetTopicId,
          targetTitle,
          title: isEn
            ? `Switch branch "${targetTitle}" layout to ${op.structure}`
            : `切换分支「${targetTitle}」局部结构`,
          afterText: op.structure,
          op,
          status: "pending",
        });
        break;
      }
      case "setStyle": {
        const rootTitle = richTextToPlainText(sheet.rootTopic.title) || (isEn ? "Canvas" : "画布");
        const parts = [
          isValidStructure(op.structure) ? op.structure : undefined,
          isValidPalette(op.paletteId) ? op.paletteId : undefined,
          isValidSkeleton(op.skeletonId) ? op.skeletonId : undefined,
        ].filter(Boolean);
        if (!parts.length) break;
        proposals.push({
          id,
          sheetId,
          kind: "restyle",
          targetTopicId: sheet.rootTopic.id,
          targetTitle: rootTitle,
          title: isEn ? "Update layout & visual theme" : "更新结构与主题配色",
          afterText: parts.join(" · "),
          op,
          status: "pending",
        });
        break;
      }
      case "arrangeRootBranches": {
        const rootTitle = richTextToPlainText(sheet.rootTopic.title) || (isEn ? "Canvas" : "画布");
        proposals.push({
          id,
          sheetId,
          kind: "arrange",
          targetTopicId: op.targetTopicId,
          targetTitle: rootTitle,
          title: isEn ? "Rearrange main branches" : "重新排列一级分支",
          detail: isEn
            ? `Left: ${op.left.length} · Right: ${op.right.length}`
            : `左侧 ${op.left.length} 个 · 右侧 ${op.right.length} 个`,
          op,
          status: "pending",
        });
        break;
      }
    }
  }

  return proposals.map((item) => {
    const precondition = proposalSnapshot(doc, sheetId, item.op) ?? undefined;
    const before = findTopicLocation(sheet, item.targetTopicId)?.topic.provenance?.citations ?? [];
    let citationChanges: AiProposalItem["citationChanges"];
    if (item.op.kind === "setProvenance") citationChanges = citationDiff(before, item.op.citations ?? []);
    if (item.op.kind === "addChildren") {
      const added: TopicCitation[] = [];
      const visit = (children: typeof item.op.items) => {
        for (const child of children) {
          added.push(...(child.citations ?? []));
          if (child.children) visit(child.children);
        }
      };
      visit(item.op.items);
      citationChanges = { added, removed: [] };
    }
    return { ...item, precondition,
      ...(sheet.sourceTask ? { sourceTask: { version: sheet.sourceTask.version, taskId: sheet.sourceTask.taskId,
        selectionHash: sheet.sourceTask.selectionHash, mode: sheet.sourceTask.mode } } : {}),
      ...(citationChanges ? { citationChanges } : {}),
      ...(evidenceSources ? { evidenceSources: [...evidenceSources] } : {}) };
  });
}

export function applyAiProposalItem(
  adapter: SyncAdapter,
  item: AiProposalItem,
  coalesceKey = `proposal:${item.id}`,
  locale: Locale = getLocale(),
): ApplyAiProposalsReport {
  return applyAiProposalsBatch(adapter, [item], coalesceKey, locale);
}

/** Record the exact reducer commands (including generated IDs) in an isolated adapter first. */
class ProposalPlanAdapter extends LocalImmerSyncAdapter {
  readonly commands: MindmapCommand[] = [];
  override applyCommand(command: MindmapCommand, options?: ApplyCommandOptions) {
    const rejected = super.applyCommand(command, options);
    if (rejected) throw new Error(rejected.code);
    this.commands.push(command);
    return undefined;
  }
}

function emptyProposalReport(): ApplyAiProposalsReport {
  return { appliedCount: 0, addedNodes: 0, updatedNodes: 0, steps: [], highlights: [],
    outcomes: [], recoveryRequired: false, recoverySnapshots: [] };
}

function mergeReport(target: ApplyAiProposalsReport, report: ApplyAiCommandsReport) {
  target.appliedCount += report.appliedCount;
  target.addedNodes += report.addedNodes;
  target.updatedNodes += report.updatedNodes;
  target.steps.push(...report.steps);
  target.highlights.push(...report.highlights);
  if (report.editNotice) target.editNotice = report.editNotice;
  if (report.layoutChanged) target.layoutChanged = report.layoutChanged;
  if (report.paletteChanged) target.paletteChanged = report.paletteChanged;
}

function bindCanonicalProposalEvidence(planned: ProposalPlanAdapter, group: AiProposalItem[]) {
  const refs = group.flatMap((item) => item.evidenceSources ?? []);
  if (!refs.length) return;
  const targets = new Map<string, { sheetId: string; topicId: string }>();
  const visit = (commands: readonly MindmapCommand[]) => {
    for (const command of commands) {
      if (command.type === "batch") visit(command.commands);
      else if (command.type === "topic/setProvenance") targets.set(canonical([command.sheetId, command.topicId]), command);
    }
  };
  visit(planned.commands);
  for (const { sheetId, topicId } of targets.values()) {
    const sheet = planned.getDocument().sheets.find((candidate) => candidate.id === sheetId);
    const provenance = sheet && findTopicLocation(sheet, topicId)?.topic.provenance;
    if (!sheet || !provenance?.citations?.length) continue;
    const sources = provenance.citations.flatMap((citation) => {
      const source = refs.find((ref) => ref.citationId === citation.id);
      return source ? [source] : [];
    });
    if (sources.length !== provenance.citations.length) continue;
    const binding = createTopicEvidenceBinding(sheet, topicId, { kind: "generated", sources });
    if (binding) planned.applyCommand({ type: "topic/setProvenance", sheetId, topicId,
      provenance: { ...provenance, evidenceBinding: binding } });
  }
}

export interface PreparedAiProposalsBatch {
  coalesceKey: string;
  locale: Locale;
  groups: Array<{
    items: AiProposalItem[];
    blocked: AiProposalOutcome[];
    commands: MindmapCommand[];
    before: MindmapDocument;
    proposed: MindmapDocument;
    report: ApplyAiCommandsReport;
  }>;
  /** Exact, detached documents to persist before calling applyPreparedAiProposalsBatch. */
  recoverySnapshots: ApplyAiProposalsReport["recoverySnapshots"];
}

/** Prepare once so generated topic IDs in durable recovery match the commands actually applied. */
export function prepareAiProposalsBatch(
  document: MindmapDocument,
  items: AiProposalItem[],
  coalesceKey = `proposal-batch:${Date.now().toString(36)}`,
  locale: Locale = getLocale(),
): PreparedAiProposalsBatch {
  const prepared: PreparedAiProposalsBatch = { coalesceKey, locale, groups: [], recoverySnapshots: [] };
  let documentBeforeGroup = structuredClone(document);
  const groups = new Map<string, AiProposalItem[]>();
  for (const item of structuredClone(items)) {
    if (item.status === "accepted" || item.status === "rejected") continue;
    const key = canonical([item.sheetId, item.targetTopicId]);
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }

  for (const group of groups.values()) {
    const before = documentBeforeGroup;
    const preparedGroup: PreparedAiProposalsBatch["groups"][number] = {
      items: group, blocked: [], commands: [], before, proposed: before, report: emptyProposalReport(),
    };
    prepared.groups.push(preparedGroup);
    const checks = group.map((item) => item.reviewReason === "apply_failed" || item.reviewReason === "changed_after_apply"
      ? { status: "conflict" as const, reason: item.reviewReason } : inspectAiProposal(before, item));
    if (checks.some((check) => check.status !== "pending")) {
      // Content and evidence changes to the same target are a dependency group.
      // An independent target can still be accepted by Accept All.
      group.forEach((item, index) => {
        const check = checks[index];
        preparedGroup.blocked.push({ id: item.id,
          status: check.status === "pending" ? "stale" : check.status,
          reason: check.reason ?? "dependency_changed" });
      });
      continue;
    }

    const planned = new ProposalPlanAdapter(before);
    const groupReport = emptyProposalReport();
    try {
      for (const item of group) {
        if (sanitizeAiSafeCommands([item.op]).length !== 1) throw new Error("Invalid proposal operation");
        mergeReport(groupReport, applyAiCommandsDetailed(planned, item.sheetId, [item.op], coalesceKey, locale));
      }
      // Bind only canonical evidence writes after all dependent text edits. Ordinary
      // title/note updates retain an old binding and correctly become stale.
      bindCanonicalProposalEvidence(planned, group);
    } catch {
      preparedGroup.blocked.push(...group.map((item) => ({ id: item.id, status: "conflict" as const, reason: "preflight_failed" as const })));
      continue;
    }
    preparedGroup.commands = planned.commands;
    preparedGroup.report = groupReport;
    preparedGroup.proposed = documentBeforeGroup = planned.getDocument();
    if (planned.commands.length) prepared.recoverySnapshots.push({
      proposalIds: group.map((item) => item.id), before, proposed: planned.getDocument(),
    });
  }
  return prepared;
}

/** Recheck the live document after any persistence await; never restore a whole old document. */
export function applyPreparedAiProposalsBatch(adapter: SyncAdapter, prepared: PreparedAiProposalsBatch): ApplyAiProposalsReport {
  const report = emptyProposalReport();
  const { coalesceKey, locale } = prepared;
  for (const plan of prepared.groups) {
    const group = plan.items;
    if (plan.blocked.length) { report.outcomes.push(...plan.blocked); continue; }
    const before = adapter.getDocument();
    // Re-check immediately before the single reducer batch. runTransaction groups undo
    // history but does NOT roll back, so it must not be used as an atomicity guarantee.
    if (group.some((item) => inspectAiProposal(adapter.getDocument(), item).status !== "pending")) {
      report.outcomes.push(...group.map((item) => ({ id: item.id, status: "stale" as const, reason: "dependency_changed" as const })));
      continue;
    }
    let failure: AiProposalIssue | undefined;
    try {
      const rejected = plan.commands.length > 0 ? adapter.applyCommand(
        { type: "batch", commands: plan.commands, label: coalesceKey },
        { coalesceKey, coalesceWindowMs: null },
      ) : undefined;
      if (rejected) failure = "apply_failed";
    } catch {
      failure = "apply_failed";
    }
    const after = adapter.getDocument();
    if (!failure && group.some((item) => proposalSourceTaskIssue(after, item) || canonical(proposalSnapshot(after, item.sheetId, item.op)) !==
      canonical(proposalSnapshot(plan.proposed, item.sheetId, item.op)))) {
      failure = "changed_after_apply";
    }
    if (failure) {
      report.outcomes.push(...group.map((item) => ({ id: item.id, status: "conflict" as const, reason: failure })));
      if (after !== before) {
        report.recoveryRequired = true;
        report.recoverySnapshots.push({ proposalIds: group.map((item) => item.id), before, proposed: plan.proposed });
      }
      // Retain the actual canvas, including concurrent edits. Restoring a whole-document
      // snapshot here would erase those edits; the host offers inspection and explicit undo.
      continue;
    }
    mergeReport(report, plan.report);
    report.outcomes.push(...group.map((item) => ({ id: item.id, status: "accepted" as const,
      appliedState: proposalSnapshot(after, item.sheetId, item.op) ?? undefined })));
  }
  if (report.outcomes.some((outcome) => outcome.status !== "accepted")) {
    report.editNotice = isChineseLocale(locale)
      ? report.recoveryRequired ? "应用未完成。请检查画布与保留的提案，必要时使用撤销；未自动恢复旧图。" : "部分提案的内容或上下文已变化，请检查后重新生成。"
      : report.recoveryRequired ? "The update did not finish. Inspect the canvas and retained proposals; use Undo if needed. No old snapshot was restored."
        : "Some proposals could not be applied. Review the current content and regenerate them.";
  }
  return report;
}

export function applyAiProposalsBatch(
  adapter: SyncAdapter,
  items: AiProposalItem[],
  coalesceKey = `proposal-batch:${Date.now().toString(36)}`,
  locale: Locale = getLocale(),
): ApplyAiProposalsReport {
  return applyPreparedAiProposalsBatch(adapter, prepareAiProposalsBatch(adapter.getDocument(), items, coalesceKey, locale));
}
