import { getWebMessages } from "../i18n.js";

export const MAX_PDF_SOURCE_BYTES = 24 * 1024 * 1024;
export const MAX_PDF_PAGES = 200;
const MAX_PASSAGE_QUOTE_CHARS = 800;

export interface PdfExtractedPassage {
  locator: string;
  quote: string;
  sourceKind: "pdf";
}

export interface PdfSourceParseResult {
  title: string;
  pageCount: number;
  scannedPages: number;
  passages: PdfExtractedPassage[];
  warnings: string[];
}

interface PdfTextItemLike {
  str?: unknown;
  hasEOL?: unknown;
  transform?: unknown;
}

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d] as const; // "%PDF-"

function hasPdfHeader(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.byteLength, 1024);
  for (let i = 0; i <= limit - PDF_MAGIC.length; i += 1) {
    let match = true;
    for (let j = 0; j < PDF_MAGIC.length; j += 1) {
      if (bytes[i + j] !== PDF_MAGIC[j]) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }
  return false;
}

function splitLongChunkSafely(paragraph: string, maxChars = MAX_PASSAGE_QUOTE_CHARS): string[] {
  const chunks: string[] = [];
  let remaining = paragraph.trim();
  while (remaining.length > maxChars) {
    let end = maxChars;
    const windowSlice = remaining.slice(0, end);
    // Prefer splitting at sentence/clause boundaries when available in the latter 65% of the chunk
    const minBoundary = Math.floor(maxChars * 0.65);
    let splitAt = -1;
    for (let i = windowSlice.length - 1; i >= minBoundary; i -= 1) {
      const ch = windowSlice[i];
      if (ch === "\n" || ch === "。" || ch === "！" || ch === "？" || ch === "；") {
        splitAt = i + 1;
        break;
      }
      if ((ch === "." || ch === "!" || ch === "?" || ch === ";") && /\s/.test(windowSlice[i + 1] ?? " ")) {
        splitAt = i + 1;
        break;
      }
    }
    if (splitAt === -1) {
      const wsIdx = windowSlice.search(/\s+\S*$/u);
      if (wsIdx >= minBoundary) splitAt = wsIdx;
    }
    if (splitAt > 0) {
      end = splitAt;
    } else if (/[\uD800-\uDBFF]/.test(remaining[end - 1])) {
      end -= 1;
    }
    const head = remaining.slice(0, end).trim();
    if (head) chunks.push(head);
    remaining = remaining.slice(end).trimStart();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

function extractParagraphsFromPdfItems(items: readonly PdfTextItemLike[]): string[] {
  const lines: Array<{ y: number | null; text: string }> = [];
  let currentLine = "";
  let currentY: number | null = null;

  const flushLine = () => {
    const cleaned = currentLine.replace(/[ \t\f\v]+/g, " ").trim();
    if (cleaned) {
      lines.push({ y: currentY, text: cleaned });
    }
    currentLine = "";
    currentY = null;
  };

  for (const item of items) {
    if (typeof item.str !== "string") continue;
    const raw = item.str.replaceAll("\0", "");
    const y =
      Array.isArray(item.transform) && typeof item.transform[5] === "number" && Number.isFinite(item.transform[5])
        ? item.transform[5]
        : null;

    if (currentY !== null && y !== null && Math.abs(y - currentY) > 4.5 && currentLine.trim()) {
      flushLine();
    }

    if (raw) {
      if (
        currentLine &&
        !/\s$/.test(currentLine) &&
        !/^\s/.test(raw) &&
        /[A-Za-z0-9]$/.test(currentLine) &&
        /^[A-Za-z0-9]/.test(raw)
      ) {
        currentLine += " ";
      }
      currentLine += raw;
      if (currentY === null && y !== null) currentY = y;
    }

    if (item.hasEOL === true) {
      flushLine();
    }
  }
  flushLine();

  if (lines.length === 0) return [];

  // Group lines into paragraphs when vertical spacing jumps significantly or bullet/heading starts
  const paragraphs: string[] = [];
  let acc = "";
  let prevY: number | null = null;
  const gaps: number[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const a = lines[i - 1].y;
    const b = lines[i].y;
    if (a !== null && b !== null) {
      const dy = Math.abs(a - b);
      if (dy > 1 && dy < 80) gaps.push(dy);
    }
  }
  gaps.sort((x, y) => x - y);
  const medianGap = gaps.length > 0 ? gaps[Math.floor(gaps.length / 2)] : 14;
  const paragraphGapThreshold = Math.max(18, medianGap * 1.65);

  for (const line of lines) {
    const isNewBlock =
      acc.length > 0 &&
      ((prevY !== null && line.y !== null && Math.abs(prevY - line.y) >= paragraphGapThreshold) ||
        /^(?:[-•*▪◦]|\d+[.)]|[A-Z0-9]+\.\d+|第[一二三四五六七八九十百\d]+[章节部分条]|#{1,6}\s)/.test(line.text));

    if (isNewBlock || acc.length + line.text.length > MAX_PASSAGE_QUOTE_CHARS) {
      if (acc.trim()) paragraphs.push(acc.trim());
      acc = line.text;
    } else if (!acc) {
      acc = line.text;
    } else if (/-$/.test(acc) && /^[a-z]/.test(line.text)) {
      acc = acc.slice(0, -1) + line.text;
    } else if (/[\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]$/.test(acc) && /^[\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/.test(line.text)) {
      acc += line.text;
    } else {
      acc += ` ${line.text}`;
    }
    prevY = line.y;
  }
  if (acc.trim()) paragraphs.push(acc.trim());

  return paragraphs.flatMap((p) => splitLongChunkSafely(p, MAX_PASSAGE_QUOTE_CHARS));
}

let workerConfigured = false;

async function loadPdfJs() {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const maybeProcess = (globalThis as { process?: { versions?: { node?: string } } }).process;
  const isNodeRuntime = Boolean(maybeProcess?.versions?.node);
  if (!isNodeRuntime && !workerConfigured && !pdfjs.GlobalWorkerOptions.workerSrc) {
    pdfjs.GlobalWorkerOptions.workerSrc = new URL(
      "pdfjs-dist/legacy/build/pdf.worker.min.mjs",
      import.meta.url,
    ).toString();
    workerConfigured = true;
  }
  return pdfjs;
}

/**
 * Extracts page-anchored citations (`p.1`, `p.1 §2`, ...) from a PDF completely client-side ($0 server cost).
 */
export async function parsePdfSourceBytes(
  bytes: Uint8Array,
  options?: { fileName?: string; maxPages?: number },
): Promise<PdfSourceParseResult> {
  const messages = getWebMessages().sources;
  if (bytes.byteLength > MAX_PDF_SOURCE_BYTES) {
    throw new Error(messages.tooLarge);
  }
  const fallbackTitle =
    (options?.fileName ?? "Document.pdf").replace(/\.pdf$/i, "").trim().slice(0, 120) || "PDF Source";

  if (!hasPdfHeader(bytes)) {
    throw new Error(messages.pdfInvalidOrEncrypted);
  }

  const pdfjs = await loadPdfJs();
  // Pass a copy because pdf.js may transfer the underlying ArrayBuffer to a Web Worker
  const dataCopy = new Uint8Array(bytes.byteLength);
  dataCopy.set(bytes);

  const loadingTask = pdfjs.getDocument({
    data: dataCopy,
    useSystemFonts: false,
    disableFontFace: true,
  });

  let pdf: Awaited<typeof loadingTask.promise>;
  try {
    pdf = await loadingTask.promise;
  } catch {
    await loadingTask.destroy().catch(() => {});
    throw new Error(messages.pdfInvalidOrEncrypted);
  }

  try {
    const pageCount = pdf.numPages;
    const maxPages = Math.max(1, Math.min(MAX_PDF_PAGES, options?.maxPages ?? MAX_PDF_PAGES));
    const scannedPages = Math.min(pageCount, maxPages);
    const warnings: string[] = [];
    const passages: PdfExtractedPassage[] = [];

    for (let pageNum = 1; pageNum <= scannedPages; pageNum += 1) {
      const page = await pdf.getPage(pageNum);
      try {
        const content = await page.getTextContent();
        const pageParagraphs = extractParagraphsFromPdfItems(content.items as PdfTextItemLike[]);
        for (let idx = 0; idx < pageParagraphs.length; idx += 1) {
          const locator = pageParagraphs.length === 1 ? `p.${pageNum}` : `p.${pageNum} §${idx + 1}`;
          passages.push({
            locator: locator.slice(0, 80),
            quote: pageParagraphs[idx].slice(0, MAX_PASSAGE_QUOTE_CHARS),
            sourceKind: "pdf",
          });
        }
      } finally {
        page.cleanup();
      }
    }

    if (pageCount > scannedPages) {
      warnings.push(messages.pdfTruncatedPages(scannedPages, pageCount));
    }
    if (passages.length === 0) {
      throw new Error(messages.pdfNoText);
    }

    return {
      title: fallbackTitle,
      pageCount,
      scannedPages,
      passages,
      warnings,
    };
  } finally {
    await loadingTask.destroy().catch(() => {});
  }
}
