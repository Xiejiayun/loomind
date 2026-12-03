import type { MindmapDocument, MindmapSheet, MindmapTopic } from "./document.js";

export const MAX_SHEETS_PER_DOCUMENT = 50;
export const MAX_DOCUMENT_TOPICS = 10_000;
export const MAX_TOPIC_DEPTH = 64;
export const MAX_EQUATION_LATEX_LENGTH = 4_000;

export interface InvariantViolation {
  code:
    | "DUPLICATE_ID"
    | "DELETED_ID_REUSED"
    | "INVALID_ACTIVE_SHEET"
    | "INVALID_SUMMARY_RANGE"
    | "INVALID_HEX_COLOR"
    | "DANGLING_REFERENCE"
    | "DOCUMENT_LIMIT_EXCEEDED";
  message: string;
}

const HEX8 = /^#[0-9A-F]{8}$/;

export function collectAllTopics(sheet: MindmapSheet): Map<string, MindmapTopic> {
  const map = new Map<string, MindmapTopic>();
  const visit = (t: MindmapTopic) => {
    map.set(t.id, t);
    for (const c of t.children) visit(c);
  };
  visit(sheet.rootTopic);
  for (const f of sheet.floatingTopics) visit(f);
  for (const s of sheet.summaries) visit(s.topic);
  return map;
}

export function validateDocumentInvariants(doc: MindmapDocument): InvariantViolation[] {
  const violations: InvariantViolation[] = [];
  const deleted = new Set(doc.deletedIds);
  const seenIds = new Set<string>();

  const registerId = (id: string, kind: string) => {
    if (deleted.has(id)) {
      violations.push({
        code: "DELETED_ID_REUSED",
        message: `${kind} id "${id}" is in deletedIds`,
      });
    }
    if (seenIds.has(id)) {
      violations.push({
        code: "DUPLICATE_ID",
        message: `Duplicate ${kind} id "${id}"`,
      });
    }
    seenIds.add(id);
  };

  const checkColor = (color: string | undefined, ctx: string) => {
    if (color !== undefined && !HEX8.test(color)) {
      violations.push({
        code: "INVALID_HEX_COLOR",
        message: `${ctx} has non-normalized hex color "${color}"`,
      });
    }
  };

  const checkTopicStyleColors = (style: MindmapTopic["style"] | undefined, ctx: string) => {
    if (!style) return;
    checkColor(style.fillColor, `${ctx}.fillColor`);
    checkColor(style.strokeColor, `${ctx}.strokeColor`);
    checkColor(style.textColor, `${ctx}.textColor`);
    checkColor(style.lineColor, `${ctx}.lineColor`);
  };

  const checkThemeColors = (theme: Partial<MindmapDocument["theme"]> | undefined, ctx: string) => {
    if (!theme) return;
    checkColor(theme.canvasColor, `${ctx}.canvasColor`);
    theme.branchColors?.forEach((c, idx) => checkColor(c, `${ctx}.branchColors[${idx}]`));
    if (theme.topicStyles) {
      for (const [role, roleStyle] of Object.entries(theme.topicStyles)) {
        checkTopicStyleColors(roleStyle, `${ctx}.topicStyles.${role}`);
      }
    }
  };

  checkThemeColors(doc.theme, "theme");

  if (doc.sheets.length > MAX_SHEETS_PER_DOCUMENT) {
    violations.push({
      code: "DOCUMENT_LIMIT_EXCEEDED",
      message: `Document exceeds maximum of ${MAX_SHEETS_PER_DOCUMENT} sheets`,
    });
  }

  if (!doc.sheets.some((s) => s.id === doc.activeSheetId)) {
    violations.push({
      code: "INVALID_ACTIVE_SHEET",
      message: `activeSheetId "${doc.activeSheetId}" not found in sheets`,
    });
  }

  let totalTopics = 0;
  let topicLimitReported = false;
  let depthLimitReported = false;

  for (const sheet of doc.sheets) {
    registerId(sheet.id, "sheet");
    checkThemeColors(sheet.theme, `sheet(${sheet.id}).theme`);
    const topicMap = new Map<string, MindmapTopic>();

    const walkTopic = (topic: MindmapTopic, depth: number) => {
      totalTopics += 1;
      if (totalTopics > MAX_DOCUMENT_TOPICS) {
        if (!topicLimitReported) {
          topicLimitReported = true;
          violations.push({
            code: "DOCUMENT_LIMIT_EXCEEDED",
            message: `Document exceeds maximum of ${MAX_DOCUMENT_TOPICS} topics`,
          });
        }
        return;
      }
      if (depth > MAX_TOPIC_DEPTH) {
        if (!depthLimitReported) {
          depthLimitReported = true;
          violations.push({
            code: "DOCUMENT_LIMIT_EXCEEDED",
            message: `Topic "${topic.id}" exceeds maximum depth of ${MAX_TOPIC_DEPTH}`,
          });
        }
        return;
      }
      registerId(topic.id, "topic");
      topicMap.set(topic.id, topic);
      if (topic.equation && topic.equation.latex.length > MAX_EQUATION_LATEX_LENGTH) {
        violations.push({
          code: "DOCUMENT_LIMIT_EXCEEDED",
          message: `Topic "${topic.id}" equation exceeds ${MAX_EQUATION_LATEX_LENGTH} characters`,
        });
      }
      checkTopicStyleColors(topic.style, `topic(${topic.id}).style`);
      if (topic.callout) {
        registerId(topic.callout.id, "callout");
        checkTopicStyleColors(topic.callout.style, `callout(${topic.callout.id}).style`);
      }
      for (const child of topic.children) walkTopic(child, depth + 1);
    };

    walkTopic(sheet.rootTopic, 0);
    for (const f of sheet.floatingTopics) walkTopic(f, 0);
    for (const s of sheet.summaries) {
      registerId(s.id, "summary");
      walkTopic(s.topic, 0);
    }

    for (const s of sheet.summaries) {
      const parent = topicMap.get(s.parentId);
      if (
        !parent ||
        s.startIndex < 0 ||
        s.endIndex < s.startIndex ||
        s.endIndex >= parent.children.length
      ) {
        violations.push({
          code: "INVALID_SUMMARY_RANGE",
          message: `Summary "${s.id}" has invalid range [${s.startIndex}, ${s.endIndex}] for parent "${s.parentId}"`,
        });
      }
    }

    for (const b of sheet.boundaries) {
      registerId(b.id, "boundary");
      if (b.target.kind === "subtree") {
        if (!topicMap.has(b.target.topicId)) {
          violations.push({
            code: "DANGLING_REFERENCE",
            message: `Boundary "${b.id}" references missing topic "${b.target.topicId}"`,
          });
        }
      } else {
        const parent = topicMap.get(b.target.parentId);
        if (
          !parent ||
          b.target.startIndex < 0 ||
          b.target.endIndex < b.target.startIndex ||
          b.target.endIndex >= parent.children.length
        ) {
          violations.push({
            code: "DANGLING_REFERENCE",
            message: `Boundary "${b.id}" has invalid range [${b.target.startIndex}, ${b.target.endIndex}] for parent "${b.target.parentId}"`,
          });
        }
      }
      if (b.style) {
        checkColor(b.style.fillColor, `boundary(${b.id}).style.fillColor`);
        checkColor(b.style.strokeColor, `boundary(${b.id}).style.strokeColor`);
        checkColor(b.style.badgeColor, `boundary(${b.id}).style.badgeColor`);
      }
    }

    for (const r of sheet.relationships) {
      registerId(r.id, "relationship");
      if (!topicMap.has(r.fromId) || !topicMap.has(r.toId)) {
        violations.push({
          code: "DANGLING_REFERENCE",
          message: `Relationship "${r.id}" references missing topic (${r.fromId} -> ${r.toId})`,
        });
      }
      if (r.style) checkColor(r.style.strokeColor, `relationship(${r.id}).style.strokeColor`);
    }
  }

  return violations;
}
