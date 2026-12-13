import { getLocale, isChineseLocale, type Locale } from "../i18n.js";
import type { MindmapDocument } from "../model/document.js";
import { collectAllTopics } from "../model/invariants.js";

export type ExportFormat = "json" | "xmind" | "pdf" | "png" | "svg" | "pptx" | "markdown" | "opml";
export type FidelityLevel = "full" | "degraded" | "omitted";

export interface ExportFidelityItem {
  feature: string;
  level: FidelityLevel;
  count: number;
  note: string;
}

export interface ExportFidelityReport {
  format: ExportFormat;
  lossless: boolean;
  items: ExportFidelityItem[];
}

export function getExportFidelityReport(
  doc: MindmapDocument,
  format: ExportFormat,
  locale: Locale = getLocale(),
): ExportFidelityReport {
  const isEn = !isChineseLocale(locale);
  const sheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
  const topics = Array.from(collectAllTopics(sheet).values());

  const counts = {
    sheets: doc.sheets.length,
    images: topics.filter((t) => Boolean(t.image && doc.assets[t.image.resourceId])).length,
    embeddedImages: topics.filter((t) => Boolean(t.image && doc.assets[t.image.resourceId]?.dataBase64)).length,
    externalOnlyImages: topics.filter((t) => {
      const asset = t.image ? doc.assets[t.image.resourceId] : undefined;
      return Boolean(asset && !asset.dataBase64 && asset.externalUrl);
    }).length,
    equations: topics.filter((t) => Boolean(t.equation?.latex)).length,
    notes: topics.filter((t) => Boolean(t.note?.text.trim())).length,
    labels: topics.filter((t) => Boolean(t.labels?.length)).length,
    provenance: topics.filter((t) => Boolean(t.provenance?.citations?.length)).length,
    floating: sheet.floatingTopics.length,
    relationships: sheet.relationships.length,
    summaries: sheet.summaries.length,
    boundaries: sheet.boundaries.length,
    manualOffsets: topics.filter((t) => Boolean(t.manualOffset)).length,
  };

  if (format === "json") {
    return {
      format,
      lossless: true,
      items: [
        {
          feature: isEn ? "Full document backup" : "完整文档备份",
          level: "full",
          count: topics.length,
          note: isEn
            ? "Preserves all sheets, images, equations, styles, notes, and source citations losslessly."
            : "无损保留全部画布、图片、公式、样式、备注与来源溯源信息。",
        },
      ],
    };
  }

  const items: ExportFidelityItem[] = [];
  const add = (feature: string, level: FidelityLevel, count: number, note: string) => {
    if (count > 0) items.push({ feature, level, count, note });
  };

  if (format === "pdf" || format === "svg" || format === "png") {
    add(
      isEn ? "Inline images" : "内嵌节点图片",
      "full",
      counts.embeddedImages,
      isEn ? "Embedded directly in the exported output." : "已直接嵌入导出产物中。",
    );
    if (counts.externalOnlyImages > 0) {
      add(
        isEn ? "External-URL images" : "远程外链图片",
        "degraded",
        counts.externalOnlyImages,
        format === "png"
          ? isEn
            ? "Fetched & composited on best-effort basis during PNG export; hosts blocking CORS/proxy are skipped."
            : "PNG 导出时会尝试实时拉取并合成外链图片；若目标站点拒绝跨域或代理访问则会跳过。"
          : format === "svg"
            ? isEn
              ? "Referenced by remote HTTPS URL in SVG (not embedded offline); offline viewing depends on remote availability."
              : "SVG 中保留远程 HTTPS 引用（非离线嵌入），离线查看依赖原图可访问性。"
            : isEn
              ? "Remote image embedding in PDF depends on network/CORS access at export time."
              : "PDF 导出嵌入远程图片依赖导出时的网络与跨域可达性。",
      );
    }
    add(
      isEn ? "Math equations" : "数学公式",
      "degraded",
      counts.equations,
      isEn ? "Rendered as wrapped vector math typography (not editable LaTeX)." : "渲染为多行矢量数学排版（非可编辑 LaTeX 源码）。",
    );
    add(
      isEn ? "Long notes & citations" : "长备注与来源引用",
      "omitted",
      counts.notes + counts.provenance,
      isEn ? "Visual canvas export omits collapsed notes & citation drawers; use JSON/Markdown for full text." : "画布图像导出不包含展开式长备注与溯源原文；如需完整正文请使用 JSON 或 Markdown。",
    );
    if (counts.sheets > 1) {
      add(
        isEn ? "Multiple sheets" : "多画布工作表",
        "omitted",
        counts.sheets - 1,
        isEn ? "Exports the active sheet only." : "仅导出当前激活的画布工作表。",
      );
    }
  } else if (format === "xmind") {
    add(
      isEn ? "Images, notes, summaries & relationships" : "图片、备注、概要与关系线",
      "full",
      counts.images + counts.notes + counts.summaries + counts.relationships,
      isEn ? "Mapped to modern XMind JSON workbook format." : "映射为现代 XMind JSON 工作簿格式。",
    );
    add(
      isEn ? "Manual node offsets & source citations" : "手动节点偏移与证据溯源",
      "degraded",
      counts.manualOffsets + counts.provenance,
      isEn ? "XMind desktop may re-layout manual offsets and does not natively display Loomind provenance badges." : "XMind 桌面端重保存时可能重排手动偏移，且不原生展示 Loomind 溯源徽标。",
    );
  } else if (format === "pptx") {
    const slideCount = sheet.pitchDeck?.slides.length ?? Math.max(1, sheet.rootTopic.children.length);
    const structuredSignals =
      counts.notes +
      counts.summaries +
      counts.provenance +
      topics.filter((t) => Boolean(t.properties?.length || t.task)).length;
    add(
      isEn ? "Structured slides, native tables, charts & speaker notes" : "结构化幻灯片、原生表格、图表与演讲备注",
      "full",
      slideCount,
      isEn
        ? "Exported to 16:9 widescreen PPTX with editable shapes, native tables, native editable Excel-backed charts, 2×2 quadrants, timelines, and structured speaker notes."
        : "导出为 16:9 宽屏原生可编辑 PPTX，保留卡片形状、原生表格、Excel 可编辑数据图表、2×2 象限图、时间轴与结构化演讲者备注。",
    );
    add(
      isEn ? "Subtree diagrams, KPIs, quotes, summaries & attributes" : "聚焦子树图、核心指标、引证、概要结论与结构属性",
      "full",
      structuredSignals + (sheet.rootTopic.children.length > 0 ? 1 : 0),
      isEn
        ? "Preserved via 13 Pitch v2 semantic archetypes, high-DPI subtree spotlight visuals, verbatim citation quotes, and source footnotes."
        : "通过 13 种 Pitch v2 语义母版、高清聚焦子树图、原始引证卡片与来源脚注保留核心结构语义。",
    );
    add(
      isEn ? "Cross-branch relationship curves & freeform positions" : "跨分支关系曲线与自由画布坐标",
      "degraded",
      counts.relationships + counts.manualOffsets,
      isEn
        ? "Relationship semantics (conflicts/blockers) are synthesized into takeaways & tables rather than freeform canvas arrows."
        : "冲突/阻塞等关系语义会提炼为结论与风险表，而非原始自由曲线箭头。",
    );
    add(
      isEn ? "Floating topics & raw canvas boundaries" : "自由主题与原始画布外框",
      "omitted",
      counts.floating + counts.boundaries,
      isEn
        ? "Presentation slides focus on main hierarchical branches and synthesized storylines."
        : "演示文稿聚焦主干层级与叙事主线，不含孤立自由主题与原始画布外框。",
    );
    if (counts.sheets > 1) {
      add(
        isEn ? "Multiple sheets" : "多画布工作表",
        "omitted",
        counts.sheets - 1,
        isEn ? "Exports the active sheet only." : "仅导出当前激活的画布工作表。",
      );
    }
  } else if (format === "markdown" || format === "opml") {
    add(
      isEn ? "Hierarchy, tasks & notes" : "层级结构、任务与备注",
      "full",
      topics.length,
      isEn ? "Preserves structured outline, tasks, and notes." : "保留完整层级大纲、任务状态与备注。",
    );
    add(
      isEn ? "Visual layout, images & boundaries" : "视觉布局、图片与外框",
      "omitted",
      counts.images + counts.boundaries + counts.relationships,
      isEn ? "Plain-text outline format omits visual layout coordinates and binary images." : "纯文本大纲格式不含画布坐标、样式与二进制图片。",
    );
    if (counts.sheets > 1) {
      add(
        isEn ? "Multiple sheets" : "多画布工作表",
        "omitted",
        counts.sheets - 1,
        isEn ? "Exports the active sheet only." : "仅导出当前激活的画布工作表。",
      );
    }
  }

  const lossless = items.every((item) => item.level === "full");
  return { format, lossless, items };
}
