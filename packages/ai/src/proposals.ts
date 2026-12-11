import {
  findTopicLocation,
  getLocale,
  isChineseLocale,
  richTextToPlainText,
  type Locale,
  type MindmapDocument,
  type MindmapTaskStatus,
  type SyncAdapter,
  type TopicCitation,
  type TopicOrigin,
} from "@loomind/core";
import {
  AiSafeCommandSchema,
  isValidPalette,
  isValidSkeleton,
  isValidStructure,
  type AiSafeCommand,
} from "./protocol.js";
import { applyAiCommandsDetailed, type ApplyAiCommandsReport } from "./actions.js";

export type AiProposalKind = "add" | "modify" | "restyle" | "arrange";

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
  status: "pending" | "accepted" | "rejected";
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
): AiProposalItem[] {
  const isEn = !isChineseLocale(locale);
  const sheet = doc.sheets.find((s) => s.id === sheetId);
  if (!sheet) return [];

  const proposals: AiProposalItem[] = [];
  let idx = 0;

  for (const rawOp of ops) {
    const parsed = AiSafeCommandSchema.safeParse(rawOp);
    if (!parsed.success) continue;
    const op = parsed.data;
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

  return proposals;
}

export function applyAiProposalItem(
  adapter: SyncAdapter,
  item: AiProposalItem,
  coalesceKey = `proposal:${item.id}`,
  locale: Locale = getLocale(),
): ApplyAiCommandsReport {
  return applyAiCommandsDetailed(adapter, item.sheetId, [item.op], coalesceKey, locale);
}

export function applyAiProposalsBatch(
  adapter: SyncAdapter,
  items: AiProposalItem[],
  coalesceKey = `proposal-batch:${Date.now().toString(36)}`,
  locale: Locale = getLocale(),
): ApplyAiCommandsReport {
  const pending = items.filter((item) => item.status === "pending");
  if (pending.length === 0) {
    return { appliedCount: 0, addedNodes: 0, updatedNodes: 0, steps: [], highlights: [] };
  }
  const sheetId = pending[0].sheetId;
  return applyAiCommandsDetailed(
    adapter,
    sheetId,
    pending.map((item) => item.op),
    coalesceKey,
    locale,
  );
}
