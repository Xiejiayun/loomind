import React from "react";
import { Check, ExternalLink } from "lucide-react";
import { sanitizeSafeHref } from "../canvas/contrast.js";

function renderInlineMarkdown(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const pattern =
    /`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|__([^_]+)__|~~([^~]+)~~|\*([^*\n]+)\*|_([^_\n]+)_/g;
  let lastIndex = 0;
  let matchIdx = 0;

  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (start > lastIndex) {
      nodes.push(text.slice(lastIndex, start));
    }
    const key = `${keyPrefix}-${matchIdx++}`;
    if (match[1] !== undefined) {
      nodes.push(
        <code
          key={key}
          className="rounded bg-[var(--lm-bg-elevated)] px-1 py-0.5 font-mono text-[11px] text-[var(--lm-iris)]"
        >
          {match[1]}
        </code>,
      );
    } else if (match[2] !== undefined && match[3] !== undefined) {
      const safeHref = sanitizeSafeHref(match[3].trim());
      if (safeHref) {
        nodes.push(
          <a
            key={key}
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-0.5 font-medium text-[var(--lm-iris)] underline underline-offset-2"
          >
            <span>{match[2]}</span>
            <ExternalLink className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
          </a>,
        );
      } else {
        nodes.push(`${match[2]} (${match[3]})`);
      }
    } else if (match[4] !== undefined || match[5] !== undefined) {
      nodes.push(
        <strong key={key} className="font-semibold text-[var(--lm-text-primary)]">
          {match[4] ?? match[5]}
        </strong>,
      );
    } else if (match[6] !== undefined) {
      nodes.push(
        <del key={key} className="opacity-65">
          {match[6]}
        </del>,
      );
    } else if (match[7] !== undefined || match[8] !== undefined) {
      nodes.push(<em key={key}>{match[7] ?? match[8]}</em>);
    }
    lastIndex = start + match[0].length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\||\|$/g, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return false;
  const cells = splitTableRow(trimmed);
  return cells.length >= 2 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

export const MarkdownNotePreview: React.FC<{ markdown: string; emptyLabel: string }> = ({
  markdown,
  emptyLabel,
}) => {
  const normalized = markdown.replace(/\r\n?/g, "\n").trim();
  if (!normalized) {
    return (
      <div
        data-note-preview="empty"
        className="flex min-h-[156px] items-center justify-center rounded-xl border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-canvas)] px-4 py-6 text-xs text-[var(--lm-text-muted)]"
      >
        {emptyLabel}
      </div>
    );
  }

  const lines = normalized.split("\n");
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith("```")) {
      const lang = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(
        <div
          key={`code-${blocks.length}`}
          className="overflow-x-auto rounded-lg border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-elevated)] p-2.5"
        >
          {lang && (
            <div className="mb-1 font-mono text-[10px] uppercase tracking-wider text-[var(--lm-text-muted)]">
              {lang}
            </div>
          )}
          <pre className="font-mono text-[11px] leading-relaxed text-[var(--lm-text-primary)]">
            <code>{codeLines.join("\n")}</code>
          </pre>
        </div>,
      );
      continue;
    }

    // Horizontal rule
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push(<hr key={`hr-${blocks.length}`} className="border-[var(--lm-border-subtle)]" />);
      i += 1;
      continue;
    }

    // Heading (# .. ######)
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const content = renderInlineMarkdown(headingMatch[2], `h-${blocks.length}`);
      const sizeCls =
        level === 1
          ? "text-sm font-bold"
          : level === 2
            ? "text-[13px] font-semibold"
            : "text-xs font-semibold";
      blocks.push(
        <div key={`h-${blocks.length}`} data-md-heading={level} className={`${sizeCls} text-[var(--lm-text-primary)]`}>
          {content}
        </div>,
      );
      i += 1;
      continue;
    }

    // Markdown table
    if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
      const headers = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes("|") && lines[i].trim() !== "") {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      blocks.push(
        <div
          key={`tbl-${blocks.length}`}
          className="overflow-x-auto rounded-lg border border-[var(--lm-border-subtle)]"
        >
          <table className="w-full border-collapse text-left text-[11px]">
            <thead className="bg-[var(--lm-bg-elevated)] text-[var(--lm-text-primary)]">
              <tr>
                {headers.map((h, cIdx) => (
                  <th key={cIdx} className="border-b border-[var(--lm-border-subtle)] px-2.5 py-1.5 font-semibold">
                    {renderInlineMarkdown(h, `th-${blocks.length}-${cIdx}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rIdx) => (
                <tr key={rIdx} className="border-b border-[var(--lm-border-subtle)] last:border-b-0">
                  {headers.map((_, cIdx) => (
                    <td key={cIdx} className="px-2.5 py-1.5 text-[var(--lm-text-secondary)]">
                      {renderInlineMarkdown(row[cIdx] ?? "", `td-${blocks.length}-${rIdx}-${cIdx}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push(
        <blockquote
          key={`bq-${blocks.length}`}
          className="border-l-2 border-[var(--lm-iris)] pl-3 text-xs italic text-[var(--lm-text-secondary)]"
        >
          {renderInlineMarkdown(quoteLines.join(" "), `bq-${blocks.length}`)}
        </blockquote>,
      );
      continue;
    }

    // Bullet / task / numbered lists
    const listMatch = /^([-*+]|\d+\.)\s+(.+)$/.exec(trimmed);
    if (listMatch) {
      const isOrdered = /\d+\./.test(listMatch[1]);
      const items: Array<{ text: string; checked?: boolean }> = [];
      while (i < lines.length) {
        const m = /^([-*+]|\d+\.)\s+(.+)$/.exec(lines[i].trim());
        if (!m) break;
        const itemBody = m[2];
        const taskMatch = /^\[([ xX])\]\s+(.+)$/.exec(itemBody);
        if (taskMatch) {
          items.push({ checked: taskMatch[1].toLowerCase() === "x", text: taskMatch[2] });
        } else {
          items.push({ text: itemBody });
        }
        i += 1;
      }
      const ListTag = isOrdered ? "ol" : "ul";
      blocks.push(
        <ListTag
          key={`list-${blocks.length}`}
          className={`space-y-1 text-xs text-[var(--lm-text-primary)] ${
            isOrdered ? "list-decimal pl-4" : "pl-1"
          }`}
        >
          {items.map((item, idx) => (
            <li
              key={idx}
              className={
                item.checked !== undefined || !isOrdered
                  ? "flex items-start gap-2 leading-relaxed"
                  : "leading-relaxed"
              }
            >
              {item.checked !== undefined ? (
                <span
                  aria-hidden="true"
                  data-md-task={item.checked ? "done" : "todo"}
                  className={`mt-1 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border ${
                    item.checked
                      ? "border-emerald-500 bg-emerald-500 text-white"
                      : "border-[var(--lm-border-strong)] bg-transparent"
                  }`}
                >
                  {item.checked && <Check className="h-2.5 w-2.5" strokeWidth={3} />}
                </span>
              ) : !isOrdered ? (
                <span aria-hidden="true" className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--lm-text-muted)]" />
              ) : null}
              <span className={item.checked ? "line-through opacity-70" : ""}>
                {renderInlineMarkdown(item.text, `li-${blocks.length}-${idx}`)}
              </span>
            </li>
          ))}
        </ListTag>,
      );
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !lines[i].trim().startsWith("```") &&
      !lines[i].trim().startsWith(">") &&
      !/^(#{1,6})\s+/.test(lines[i].trim()) &&
      !/^([-*+]|\d+\.)\s+/.test(lines[i].trim()) &&
      !/^(?:-{3,}|\*{3,}|_{3,})$/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    blocks.push(
      <p key={`p-${blocks.length}`} className="text-xs leading-relaxed text-[var(--lm-text-primary)]">
        {renderInlineMarkdown(paraLines.join(" "), `p-${blocks.length}`)}
      </p>,
    );
  }

  return (
    <div
      data-note-preview="rendered"
      className="max-h-[260px] min-h-[156px] space-y-2.5 overflow-y-auto rounded-xl border border-[var(--lm-border-strong)] bg-[var(--lm-bg-canvas)] px-3.5 py-3"
    >
      {blocks}
    </div>
  );
};
