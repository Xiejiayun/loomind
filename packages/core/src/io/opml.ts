import {
  createDocument,
  createSheet,
  createTopic,
  generateId,
  richTextToPlainText,
  type MindmapDocument,
  type MindmapTask,
  type MindmapTaskStatus,
  type MindmapTopic,
} from "../model/document.js";
import { MAX_DOCUMENT_TOPICS, MAX_TOPIC_DEPTH, validateDocumentInvariants } from "../model/invariants.js";
import { MindmapDocumentSchema } from "../model/schema.js";
import { sanitizeSafeHref } from "../model/svg-safety.js";

const DEFAULT_MULTI_ROOT_TITLE = "OPML 导入";

function escapeAttr(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\n/g, "&#10;");
}

function safeCodePoint(cp: number): string {
  if (!Number.isInteger(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
    return "\uFFFD";
  }
  return String.fromCodePoint(cp);
}

function unescapeXml(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => safeCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => safeCodePoint(parseInt(dec, 10)))
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function extractHeadTitle(xml: string): string | null {
  const headMatch = /<head\b[^>]*>([\s\S]*?)<\/head>/i.exec(xml);
  if (!headMatch) return null;
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(headMatch[1]);
  if (!titleMatch) return null;
  const title = unescapeXml(titleMatch[1]).trim();
  return title.length > 0 ? title : null;
}

const VALID_TASK_STATUSES = new Set<MindmapTaskStatus>(["todo", "in_progress", "done", "blocked"]);

function parseOpmlTask(attrs: Record<string, string>): MindmapTask | undefined {
  const rawStatus = (attrs._task ?? attrs._status ?? "").trim().toLowerCase();
  let status: MindmapTaskStatus | undefined;
  if (VALID_TASK_STATUSES.has(rawStatus as MindmapTaskStatus)) {
    status = rawStatus as MindmapTaskStatus;
  } else if (rawStatus === "checked" || rawStatus === "complete" || rawStatus === "completed") {
    status = "done";
  } else if (rawStatus === "unchecked" || rawStatus === "open" || rawStatus === "pending") {
    status = "todo";
  } else if (rawStatus === "in-progress" || rawStatus === "doing") {
    status = "in_progress";
  }
  if (!status) return undefined;

  const task: MindmapTask = { status };
  if (attrs._priority) {
    const p = Number(attrs._priority);
    if (p === 1 || p === 2 || p === 3 || p === 4) task.priority = p;
  }
  if (attrs._owner?.trim()) task.owner = attrs._owner.trim().slice(0, 80);
  if (attrs._startDate?.trim()) task.startDate = attrs._startDate.trim().slice(0, 32);
  if (attrs._dueDate?.trim()) task.dueDate = attrs._dueDate.trim().slice(0, 32);
  if (attrs._progress !== undefined && attrs._progress !== "") {
    const prog = Number(attrs._progress);
    if (Number.isFinite(prog)) task.progress = Math.max(0, Math.min(100, Math.round(prog)));
  }
  return task;
}

export function exportToOpml(doc: MindmapDocument, sheetId?: string): string {
  const sheet =
    doc.sheets.find((s) => s.id === (sheetId ?? doc.activeSheetId)) ?? doc.sheets[0];

  const renderNode = (topic: MindmapTopic, indent: string): string => {
    const text = escapeAttr(richTextToPlainText(topic.title));
    const noteAttr = topic.note?.text ? ` _note="${escapeAttr(topic.note.text)}"` : "";
    const safeUrl = topic.href?.kind === "url" ? sanitizeSafeHref(topic.href.target) : null;
    const urlAttr = safeUrl ? ` url="${escapeAttr(safeUrl)}"` : "";
    const subtitleAttr = topic.subtitle?.trim() ? ` _subtitle="${escapeAttr(topic.subtitle.trim())}"` : "";
    const labelsAttr = topic.labels && topic.labels.length > 0
      ? ` _labels="${escapeAttr(topic.labels.join(", "))}"`
      : "";
    let taskAttrs = "";
    if (topic.task) {
      taskAttrs += ` _task="${escapeAttr(topic.task.status)}" _status="${escapeAttr(topic.task.status)}"`;
      if (topic.task.priority !== undefined) taskAttrs += ` _priority="${topic.task.priority}"`;
      if (topic.task.owner) taskAttrs += ` _owner="${escapeAttr(topic.task.owner)}"`;
      if (topic.task.startDate) taskAttrs += ` _startDate="${escapeAttr(topic.task.startDate)}"`;
      if (topic.task.dueDate) taskAttrs += ` _dueDate="${escapeAttr(topic.task.dueDate)}"`;
      if (topic.task.progress !== undefined) taskAttrs += ` _progress="${topic.task.progress}"`;
    }
    const extraAttrs = `${noteAttr}${urlAttr}${subtitleAttr}${labelsAttr}${taskAttrs}`;
    if (topic.children.length === 0) {
      return `${indent}<outline text="${text}"${extraAttrs} />`;
    }
    const inner = topic.children.map((c) => renderNode(c, `${indent}  `)).join("\n");
    return `${indent}<outline text="${text}"${extraAttrs}>\n${inner}\n${indent}</outline>`;
  };

  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<opml version="2.0">\n` +
    `  <head><title>${escapeAttr(sheet.title)}</title></head>\n` +
    `  <body>\n` +
    `${renderNode(sheet.rootTopic, "    ")}\n` +
    `  </body>\n` +
    `</opml>\n`
  );
}

/**
 * Zero-DOM stack OPML 2.0 parser (works identically in Node & Browser):
 * - 0 top-level <outline> or malformed/unbalanced tags: throws explicit Error.
 * - 1 top-level <outline>: preserves single root & its exact text (even if <head><title> differs).
 * - >=2 top-level <outline>: preserves all top-level outlines in order under a synthetic root
 *   titled by <head><title> (or default "OPML 导入").
 */
export function importFromOpml(xml: string): MindmapDocument {
  if (typeof xml !== "string" || xml.trim().length === 0) {
    throw new Error("Invalid OPML: empty document");
  }

  // Strip XML comments so commented-out <outline> tags are ignored
  const cleaned = xml.replace(/<!--[\s\S]*?-->/g, "");

  // Match <outline ...> or </outline>, respecting quoted attribute values that may contain '>'
  const tagRe = /<(\/)?outline\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi;
  const attrRe = /([A-Za-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

  const stack: MindmapTopic[] = [];
  const topLevel: MindmapTopic[] = [];
  let topicCount = 0;
  let match: RegExpExecArray | null;

  while ((match = tagRe.exec(cleaned)) !== null) {
    const isClose = match[1] === "/";
    const rawBody = (match[2] ?? "").trimEnd();
    const isSelfClose = rawBody.endsWith("/");
    const attrsRaw = isSelfClose ? rawBody.slice(0, -1) : rawBody;

    if (isClose) {
      if (isSelfClose) {
        throw new Error("Invalid OPML: malformed closing </outline/> tag");
      }
      if (stack.length === 0) {
        throw new Error("Invalid OPML: unexpected closing </outline> tag");
      }
      stack.pop();
      continue;
    }

    if (stack.length > MAX_TOPIC_DEPTH) {
      throw new Error(`Invalid OPML: nesting exceeds maximum depth of ${MAX_TOPIC_DEPTH}`);
    }
    topicCount += 1;
    if (topicCount > MAX_DOCUMENT_TOPICS) {
      throw new Error(`Invalid OPML: topic count exceeds maximum of ${MAX_DOCUMENT_TOPICS}`);
    }

    const attrs: Record<string, string> = {};
    attrRe.lastIndex = 0;
    let am: RegExpExecArray | null;
    while ((am = attrRe.exec(attrsRaw)) !== null) {
      const value = am[2] !== undefined ? am[2] : (am[3] ?? "");
      attrs[am[1]] = unescapeXml(value);
    }

    const task = parseOpmlTask(attrs);
    const rawUrl = attrs.url ?? attrs.htmlUrl ?? attrs.xmlUrl;
    const safeUrl = rawUrl ? sanitizeSafeHref(rawUrl) : null;
    const subtitle = attrs._subtitle?.trim();
    const labels = attrs._labels
      ? attrs._labels
          .split(/[,，]/)
          .map((l) => l.trim().slice(0, 24))
          .filter(Boolean)
          .slice(0, 6)
      : undefined;
    const topic = createTopic(generateId("opml"), attrs.text ?? "节点", {
      ...(attrs._note ? { note: { format: "markdown", text: attrs._note } } : {}),
      ...(safeUrl ? { href: { kind: "url", target: safeUrl } } : {}),
      ...(subtitle ? { subtitle } : {}),
      ...(labels && labels.length > 0 ? { labels } : {}),
      ...(task ? { task } : {}),
    });

    if (stack.length === 0) {
      topLevel.push(topic);
    } else {
      stack[stack.length - 1].children.push(topic);
    }

    if (!isSelfClose) stack.push(topic);
  }

  if (stack.length > 0) {
    throw new Error("Invalid OPML: unclosed <outline> tag");
  }
  if (topLevel.length === 0) {
    throw new Error("Invalid OPML: no <outline> elements found");
  }

  let finalRoot: MindmapTopic;
  if (topLevel.length === 1) {
    finalRoot = topLevel[0];
  } else {
    if (topicCount + 1 > MAX_DOCUMENT_TOPICS) {
      throw new Error(`Invalid OPML: topic count exceeds maximum of ${MAX_DOCUMENT_TOPICS}`);
    }
    const syntheticTitle = extractHeadTitle(cleaned) ?? DEFAULT_MULTI_ROOT_TITLE;
    finalRoot = createTopic(generateId("opml-root"), syntheticTitle, {
      children: topLevel,
    });
  }

  const doc = createDocument([createSheet("sheet-opml", richTextToPlainText(finalRoot.title), finalRoot)]);
  const parsed = MindmapDocumentSchema.safeParse(doc);
  if (!parsed.success) {
    throw new Error(`Imported OPML failed schema validation: ${parsed.error.message}`);
  }
  const violations = validateDocumentInvariants(parsed.data);
  if (violations.length > 0) {
    throw new Error(`Imported OPML failed invariant validation: ${violations.map((v) => v.message).join("; ")}`);
  }
  return parsed.data;
}
