import {
  collectAllTopics,
  getLocale,
  richTextToPlainText,
  type InlineAsset,
  type Locale,
  type MindmapDocument,
  type MindmapSheet,
  type MindmapTaskStatus,
  type MindmapTopic,
  type PitchStorySlideConfig,
} from "@loomind/core";
import { getEditorMessages } from "../i18n.js";

export type PitchSlideLayout = "cover" | "toc-grid" | "bullet-list" | "split-media";

export interface PitchBullet {
  id: string;
  text: string;
  subItems: string[];
  taskStatus?: MindmapTaskStatus;
}

export interface PitchSlide {
  id: string;
  layout: PitchSlideLayout;
  title: string;
  subtitle?: string;
  bullets: PitchBullet[];
  note?: string;
  imageDataUrl?: string;
  imageAspect?: number;
  sourceTopicId?: string;
  accentIndex: number;
  /** Zero-based branch offset so paginated TOCs keep their numbering and colors. */
  tocStartIndex?: number;
}

const MAX_BULLETS_PER_SLIDE = 6;

function flattenDeepSubItems(topic: MindmapTopic, depth = 0, out: string[] = []): string[] {
  if (depth >= 4 || out.length >= 16) return out;
  for (const child of topic.children) {
    const prefix = depth > 0 ? `${"· ".repeat(depth)}` : "";
    out.push(`${prefix}${richTextToPlainText(child.title)}`);
    if (child.children.length > 0) flattenDeepSubItems(child, depth + 1, out);
  }
  return out;
}

export function buildDefaultPitchPlan(doc: MindmapDocument, sheetId?: string): PitchStorySlideConfig[] {
  const sheet: MindmapSheet =
    doc.sheets.find((s) => s.id === (sheetId ?? doc.activeSheetId)) ?? doc.sheets[0];
  return sheet.rootTopic.children.map((branch, idx) => ({
    id: `plan-${branch.id}-${idx}`,
    topicId: branch.id,
  }));
}

export function compilePitchDeck(doc: MindmapDocument, sheetId?: string, locale: Locale = getLocale()): PitchSlide[] {
  const t = getEditorMessages(locale);
  const sheet: MindmapSheet =
    doc.sheets.find((s) => s.id === (sheetId ?? doc.activeSheetId)) ?? doc.sheets[0];
  const root = sheet.rootTopic;
  const topicMap = collectAllTopics(sheet);
  const slides: PitchSlide[] = [];

  const assetInfo = (topic: MindmapTopic): { url: string; aspect: number } | undefined => {
    if (!topic.image) return undefined;
    const asset: InlineAsset | undefined = doc.assets[topic.image.resourceId];
    if (!asset) return undefined;
    const url = asset.dataBase64 ? `data:${asset.mimeType};base64,${asset.dataBase64}` : asset.externalUrl;
    if (!url) return undefined;
    const aspect = asset.width > 0 && asset.height > 0 ? asset.width / asset.height : 4 / 3;
    return { url, aspect };
  };

  // Resolve active branch entries from persisted Director's Cut pitchPlan or default root.children
  const resolvedConfigs: Array<{ topic: MindmapTopic; cfg?: PitchStorySlideConfig }> =
    sheet.pitchPlan && sheet.pitchPlan.slides.length > 0
      ? sheet.pitchPlan.slides
          .filter((cfg) => !cfg.hidden)
          .flatMap((cfg) => {
            const topic = topicMap.get(cfg.topicId);
            return topic ? [{ topic, cfg }] : [];
          })
      : root.children.map((topic) => ({ topic }));

  // 1. Cover slide
  const rootTitle = richTextToPlainText(root.title);
  slides.push({
    id: `slide-cover-${sheet.id}`,
    layout: "cover",
    title: rootTitle,
    subtitle:
      root.subtitle ??
      (sheet.title !== rootTitle
        ? t.pitch.coverWithSheet(sheet.title, resolvedConfigs.length)
        : t.pitch.coverSections(resolvedConfigs.length)),
    bullets: resolvedConfigs.slice(0, 6).map(({ topic, cfg }) => ({
      id: topic.id,
      text: cfg?.customTitle || richTextToPlainText(topic.title),
      subItems: [],
    })),
    note: root.note?.text,
    sourceTopicId: root.id,
    accentIndex: 0,
  });

  // 2. TOC grids fit two rows of three cards in the exported slide.
  const tocPages = Math.ceil(resolvedConfigs.length / MAX_BULLETS_PER_SLIDE);
  for (let p = 0; p < tocPages; p++) {
    const startIndex = p * MAX_BULLETS_PER_SLIDE;
    slides.push({
      id: `slide-toc-${sheet.id}-${p}`,
      layout: "toc-grid",
      title: tocPages > 1 ? `${t.pitch.tocTitle} (${p + 1}/${tocPages})` : t.pitch.tocTitle,
      subtitle: richTextToPlainText(root.title),
      bullets: resolvedConfigs.slice(startIndex, startIndex + MAX_BULLETS_PER_SLIDE).map(({ topic, cfg }) => ({
        id: topic.id,
        text: cfg?.customTitle || richTextToPlainText(topic.title),
        subItems: topic.children.slice(0, 3).map((g) => richTextToPlainText(g.title)),
      })),
      accentIndex: 0,
      tocStartIndex: startIndex,
    });
  }

  // 3. Branch content slides (auto-paginate & split-media if image or long note)
  resolvedConfigs.forEach(({ topic: branch, cfg }, idx) => {
    const branchTitle = cfg?.customTitle?.trim() || richTextToPlainText(branch.title);
    const deep = Boolean(cfg?.includeDeepChildren);
    const allBullets: PitchBullet[] = branch.children.map((c) => ({
      id: c.id,
      text: richTextToPlainText(c.title),
      subItems: deep ? flattenDeepSubItems(c) : c.children.map((g) => richTextToPlainText(g.title)),
      taskStatus: c.task?.status,
    }));

    const media = assetInfo(branch);
    const noteText = cfg?.customNote ?? branch.note?.text;
    const hasSplit = Boolean(media || noteText);

    if (allBullets.length === 0) {
      slides.push({
        id: `slide-${branch.id}`,
        layout: hasSplit ? "split-media" : "bullet-list",
        title: branchTitle,
        subtitle: branch.subtitle,
        bullets: [],
        note: noteText,
        imageDataUrl: media?.url,
        imageAspect: media?.aspect,
        sourceTopicId: branch.id,
        accentIndex: idx,
      });
      return;
    }

    const totalPages = Math.ceil(allBullets.length / MAX_BULLETS_PER_SLIDE);
    for (let p = 0; p < totalPages; p++) {
      const chunk = allBullets.slice(p * MAX_BULLETS_PER_SLIDE, (p + 1) * MAX_BULLETS_PER_SLIDE);
      slides.push({
        id: `slide-${branch.id}-${p}`,
        layout: p === 0 && hasSplit ? "split-media" : "bullet-list",
        title: totalPages > 1 ? `${branchTitle} (${p + 1}/${totalPages})` : branchTitle,
        subtitle: branch.subtitle,
        bullets: chunk,
        note: noteText,
        imageDataUrl: p === 0 ? media?.url : undefined,
        imageAspect: p === 0 ? media?.aspect : undefined,
        sourceTopicId: branch.id,
        accentIndex: idx,
      });
    }
  });

  return slides;
}
