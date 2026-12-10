import {
  createDocument,
  createSheet,
  createTopic,
  generateId,
  richTextToPlainText,
  type MindmapDocument,
  type MindmapTopic,
} from "../model/document.js";
import { MAX_DOCUMENT_TOPICS, MAX_TOPIC_DEPTH, validateDocumentInvariants } from "../model/invariants.js";
import { MindmapDocumentSchema } from "../model/schema.js";

export function exportToMarkdown(doc: MindmapDocument, sheetId?: string): string {
  const sheet =
    doc.sheets.find((s) => s.id === (sheetId ?? doc.activeSheetId)) ?? doc.sheets[0];
  const lines: string[] = [];

  const walk = (topic: MindmapTopic, depth: number) => {
    const text = richTextToPlainText(topic.title).replace(/\n/g, " ");
    if (depth === 0) {
      lines.push(`# ${text}`);
    } else if (depth === 1) {
      lines.push(`\n## ${text}`);
    } else {
      const indent = "  ".repeat(depth - 2);
      const taskPrefix =
        topic.task?.status === "done"
          ? "[x] "
          : topic.task?.status === "in_progress"
            ? "[~] "
            : topic.task?.status === "blocked"
              ? "[!] "
              : topic.task?.status === "todo"
                ? "[ ] "
                : "";
      lines.push(`${indent}- ${taskPrefix}${text}`);
    }

    if (topic.note?.text) {
      const quoteIndent = depth >= 2 ? "  ".repeat(depth - 1) : "";
      for (const nl of topic.note.text.split("\n")) {
        lines.push(nl.length > 0 ? `${quoteIndent}> ${nl}` : `${quoteIndent}>`);
      }
    }

    for (const c of topic.children) walk(c, depth + 1);
  };

  walk(sheet.rootTopic, 0);
  return lines.join("\n").trim() + "\n";
}

export function importFromMarkdown(markdown: string): MindmapDocument {
  const lines = markdown.split(/\r?\n/);
  const root = createTopic("md-root", "思维导图");
  const stack: Array<{ depth: number; topic: MindmapTopic }> = [{ depth: 0, topic: root }];
  let lastTopic = root;
  let rootInitialized = false;
  let topicCount = 1;
  let inCodeFence = false;
  let fenceChar = "";
  let fenceLen = 0;
  let codeBlockLines: string[] = [];

  const appendNoteText = (target: MindmapTopic, addition: string) => {
    target.note = {
      format: "markdown",
      text: target.note ? `${target.note.text}\n${addition}` : addition,
    };
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();

    if (inCodeFence) {
      codeBlockLines.push(rawLine);
      const closeRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
      if (closeRe.test(rawLine)) {
        appendNoteText(lastTopic, codeBlockLines.join("\n"));
        inCodeFence = false;
        fenceChar = "";
        fenceLen = 0;
        codeBlockLines = [];
      }
      continue;
    }

    const fenceOpen = /^\s*(`{3,}|~{3,})/.exec(rawLine);
    if (fenceOpen) {
      inCodeFence = true;
      fenceChar = fenceOpen[1][0];
      fenceLen = fenceOpen[1].length;
      codeBlockLines = [rawLine];
      continue;
    }

    if (!trimmed) continue;

    // Blockquote -> attach as note to last topic (including bare `>` empty paragraph lines)
    if (trimmed === ">" || trimmed.startsWith("> ")) {
      const noteLine = trimmed === ">" ? "" : trimmed.slice(2);
      appendNoteText(lastTopic, noteLine);
      continue;
    }

    let depth: number;
    let text = trimmed;
    let task: MindmapTopic["task"] | undefined;

    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    const listMatch = /^(\s*)(?:[-*+]|\d+[.)])\s+(.+)$/.exec(rawLine);

    if (headingMatch) {
      const level = headingMatch[1].length;
      text = headingMatch[2].trim();
      if (level === 1 && !rootInitialized) {
        root.title = createTopic("tmp", text).title;
        rootInitialized = true;
        lastTopic = root;
        continue;
      }
      depth = Math.max(1, level - 1);
    } else if (listMatch) {
      const spaces = listMatch[1].replace(/\t/g, "  ").length;
      depth = Math.floor(spaces / 2) + 2;
      text = listMatch[2].trim();
      const taskMatch = /^\[( |x|X|~|-|!)\]\s+(.*)$/.exec(text);
      if (taskMatch) {
        const marker = taskMatch[1].toLowerCase();
        const status =
          marker === "x"
            ? "done"
            : marker === "~" || marker === "-"
              ? "in_progress"
              : marker === "!"
                ? "blocked"
                : "todo";
        task = { status };
        text = taskMatch[2];
      }
    } else {
      depth = 1;
    }

    while (stack.length > 1 && stack[stack.length - 1].depth >= depth) {
      stack.pop();
    }
    if (stack.length > MAX_TOPIC_DEPTH) {
      throw new Error(`Imported Markdown exceeds maximum nesting depth of ${MAX_TOPIC_DEPTH}`);
    }
    topicCount += 1;
    if (topicCount > MAX_DOCUMENT_TOPICS) {
      throw new Error(`Imported Markdown exceeds maximum of ${MAX_DOCUMENT_TOPICS} topics`);
    }
    const parent = stack[stack.length - 1].topic;
    const node = createTopic(generateId("md"), text, task ? { task } : undefined);
    parent.children.push(node);
    stack.push({ depth, topic: node });
    lastTopic = node;
  }

  if (inCodeFence && codeBlockLines.length > 0) {
    appendNoteText(lastTopic, codeBlockLines.join("\n"));
  }

  const doc = createDocument([createSheet("sheet-md", richTextToPlainText(root.title), root)]);
  const parsed = MindmapDocumentSchema.safeParse(doc);
  if (!parsed.success) {
    throw new Error(`Imported Markdown failed schema validation: ${parsed.error.message}`);
  }
  const violations = validateDocumentInvariants(parsed.data);
  if (violations.length > 0) {
    throw new Error(`Imported Markdown failed invariant validation: ${violations.map((v) => v.message).join("; ")}`);
  }
  return parsed.data;
}
