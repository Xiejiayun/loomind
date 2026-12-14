/**
 * Browser-safe Office Open XML (.docx / .pptx / .xlsx) parser and structural importer.
 *
 * Security & resource bounds (docs/OFFICE_AND_YOUTUBE_INTEGRATION_PLAN_2026-12-11.md §3.1):
 * - Bounded fflate streaming decompression: max 24 MiB zip, 512 entries, 4 MiB per XML part,
 *   16 MiB total decompressed XML bytes; ignores images, macros, and binary payloads.
 * - Strict path traversal rejection; internal relationship targets resolved relative to their
 *   owning part directory (e.g. `ppt/slides/slide1.xml` -> `../notesSlides/notesSlide7.xml`);
 *   external relationships (`TargetMode="External"`) ignored.
 * - Rejects XML containing `<!DOCTYPE` or `<!ENTITY` declarations (blocks XXE / billion laughs).
 * - Detects OLE2 legacy binary formats (`.doc`/`.ppt`/`.xls`) and encrypted Office packages with
 *   actionable diagnostics.
 * - V1 source passages emit `sourceKind: "text"` with bounded locators (`<= 80` chars) and
 *   quotes (`<= 800` chars) so existing schemas, fast-validate, and AI source-task contracts remain
 *   100% compatible.
 */
import { strFromU8, Unzip, UnzipInflate, UnzipPassThrough } from "fflate";
import {
  createDocument,
  createSheet,
  createTopic,
  generateId,
  type MindmapDocument,
  type MindmapSheet,
  type MindmapStructure,
  type MindmapTopic,
  type TopicProperty,
} from "../model/document.js";
import {
  MAX_DOCUMENT_TOPICS,
  MAX_SHEETS_PER_DOCUMENT,
  MAX_TOPIC_DEPTH,
  validateDocumentInvariants,
} from "../model/invariants.js";
import { MindmapDocumentSchema } from "../model/schema.js";

export const MAX_OFFICE_ZIP_BYTES = 24 * 1024 * 1024;
export const MAX_OFFICE_ENTRIES = 512;
export const MAX_OFFICE_XML_ENTRY_BYTES = 4 * 1024 * 1024;
export const MAX_OFFICE_TOTAL_XML_BYTES = 16 * 1024 * 1024;
export const MAX_XLSX_DIRECT_ROWS = 150;
export const MAX_OFFICE_PASSAGE_QUOTE_CHARS = 800;
export const MAX_OFFICE_LOCATOR_CHARS = 80;

export type OfficeFormat = "docx" | "pptx" | "xlsx";

export interface OfficeCandidatePassage {
  index: number;
  locator: string;
  quote: string;
  sourceKind: "text";
  section?: string;
}

export interface OfficeParseResult {
  format: OfficeFormat;
  title: string;
  unitCount: number;
  passages: OfficeCandidatePassage[];
  warnings: string[];
  /** For `.xlsx` workbooks: names of all discovered worksheets in workbook order. */
  sheetNames?: string[];
  /** Structural MindmapDocument produced directly from the file hierarchy (validated). */
  document: MindmapDocument;
  /** UTF-8 byte size of the serialized structural MindmapDocument JSON. */
  documentJsonBytes: number;
}

export interface OfficeParseOptions {
  fileName?: string;
  structure?: "mindmap" | "logic" | "timeline" | "treeTable" | "matrix";
  /** For `.xlsx`: optional subset of sheet names to import (defaults to all sheets). */
  selectedSheets?: string[];
  /** For `.xlsx`: 1-based row index to treat as column headers (defaults to first non-empty row). */
  headerRow?: number;
}

// OLE2 Compound File Binary magic header (`D0 CF 11 E0 A1 B1 1A E1`) used by legacy `.doc/.ppt/.xls`
// and encrypted OOXML containers (`EncryptedPackage`).
const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] as const;

function hasOle2Magic(bytes: Uint8Array): boolean {
  if (bytes.byteLength < OLE2_MAGIC.length) return false;
  for (let i = 0; i < OLE2_MAGIC.length; i += 1) {
    if (bytes[i] !== OLE2_MAGIC[i]) return false;
  }
  return true;
}

function normalizeZipEntryPath(rawName: string): string | null {
  if (!rawName || rawName.includes("\0") || rawName.includes("\\")) return null;
  if (rawName.startsWith("/") || /^[A-Za-z]:/.test(rawName)) return null;
  const parts = rawName.split("/");
  const clean: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") return null;
    clean.push(part);
  }
  return clean.length > 0 ? clean.join("/") : null;
}

function isAllowedOfficeXmlPart(path: string, format: OfficeFormat): boolean {
  if (path === "[Content_Types].xml" || path === "_rels/.rels") return true;
  if (format === "docx") {
    return (
      path === "word/document.xml" ||
      path === "word/styles.xml" ||
      path === "word/numbering.xml" ||
      path === "word/_rels/document.xml.rels" ||
      path === "docProps/core.xml"
    );
  }
  if (format === "pptx") {
    return (
      path === "ppt/presentation.xml" ||
      path === "ppt/_rels/presentation.xml.rels" ||
      /^ppt\/slides\/slide\d+\.xml$/i.test(path) ||
      /^ppt\/slides\/_rels\/slide\d+\.xml\.rels$/i.test(path) ||
      /^ppt\/notesSlides\/notesSlide\d+\.xml$/i.test(path) ||
      path === "docProps/core.xml"
    );
  }
  // xlsx
  return (
    path === "xl/workbook.xml" ||
    path === "xl/_rels/workbook.xml.rels" ||
    path === "xl/sharedStrings.xml" ||
    path === "xl/styles.xml" ||
    /^xl\/worksheets\/sheet\d+\.xml$/i.test(path) ||
    path === "docProps/core.xml"
  );
}

/**
 * Resolves an internal OOXML relationship `Target` relative to the owning part directory
 * (never relative to `_rels/`). Rejects targets that escape package root or use external schemes.
 */
export function resolveOfficeRelTarget(ownerPartPath: string, target: string): string | null {
  const trimmed = target.trim();
  if (!trimmed || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed) || trimmed.includes("\\") || trimmed.includes("\0")) {
    return null;
  }
  const baseParts = trimmed.startsWith("/")
    ? []
    : ownerPartPath.split("/").slice(0, -1);
  const targetParts = trimmed.replace(/^\/+/, "").split("/");
  const stack = [...baseParts];
  for (const part of targetParts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (stack.length === 0) return null;
      stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack.length > 0 ? stack.join("/") : null;
}

function assertSafeOfficeXml(xml: string, partName: string): void {
  // Reject DTD and entity declarations before any XML parsing (prevents XXE / entity expansion)
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) {
    throw new Error(`Unsafe XML declaration rejected in ${partName}`);
  }
}

function unzipOfficeXmlParts(zipBytes: Uint8Array, format: OfficeFormat): Record<string, string> {
  if (hasOle2Magic(zipBytes)) {
    throw new Error(
      `Encrypted Office file or legacy binary (.doc/.ppt/.xls) detected. Please decrypt or save as modern .${format} before importing.`,
    );
  }
  if (zipBytes.byteLength < 22 || zipBytes[0] !== 0x50 || zipBytes[1] !== 0x4b) {
    throw new Error(`Invalid .${format} archive: expected an Office Open XML ZIP package`);
  }
  if (zipBytes.byteLength > MAX_OFFICE_ZIP_BYTES) {
    throw new Error(`Invalid .${format} archive: file exceeds 24 MiB limit`);
  }

  const parts: Record<string, string> = Object.create(null);
  let entryCount = 0;
  let totalXmlBytes = 0;
  let failure: Error | null = null;
  let sawEncrypted = false;

  const unzipper = new Unzip((file) => {
    if (failure) return;
    entryCount += 1;
    if (entryCount > MAX_OFFICE_ENTRIES) {
      failure = new Error(`Invalid .${format} archive: entry count exceeds maximum of ${MAX_OFFICE_ENTRIES}`);
      return;
    }
    const normalized = normalizeZipEntryPath(file.name);
    if (!normalized) {
      failure = new Error(`Invalid .${format} archive: unsafe entry path rejected`);
      return;
    }
    if (normalized === "EncryptedPackage" || normalized === "EncryptionInfo") {
      sawEncrypted = true;
      return;
    }
    if (!isAllowedOfficeXmlPart(normalized, format)) return;
    if (file.originalSize !== undefined && file.originalSize > MAX_OFFICE_XML_ENTRY_BYTES) {
      failure = new Error(`Invalid .${format} archive: XML part ${normalized} exceeds 4 MiB limit`);
      return;
    }

    const chunks: Uint8Array[] = [];
    let partBytes = 0;
    file.ondata = (err, chunk, final) => {
      if (failure) return;
      if (err) {
        failure = new Error(`Invalid .${format} archive: failed to decompress ${normalized}`, { cause: err });
        return;
      }
      partBytes += chunk.byteLength;
      totalXmlBytes += chunk.byteLength;
      if (partBytes > MAX_OFFICE_XML_ENTRY_BYTES || totalXmlBytes > MAX_OFFICE_TOTAL_XML_BYTES) {
        failure = new Error(`Invalid .${format} archive: decompressed XML exceeds safety budget`);
        file.terminate();
        return;
      }
      chunks.push(chunk);
      if (final) {
        const merged = new Uint8Array(partBytes);
        let offset = 0;
        for (const c of chunks) {
          merged.set(c, offset);
          offset += c.byteLength;
        }
        const text = strFromU8(merged);
        try {
          assertSafeOfficeXml(text, normalized);
          parts[normalized] = text;
        } catch (xmlErr) {
          failure = xmlErr instanceof Error ? xmlErr : new Error(String(xmlErr));
        }
      }
    };
    file.start();
  });
  unzipper.register(UnzipPassThrough);
  unzipper.register(UnzipInflate);

  try {
    unzipper.push(zipBytes, true);
  } catch (err) {
    if (failure) throw failure;
    throw new Error(`Invalid .${format} archive: failed to unzip`, { cause: err });
  }
  if (failure) throw failure;
  if (sawEncrypted) {
    throw new Error(`Password-protected .${format} files are not supported. Remove encryption and try again.`);
  }
  return parts;
}

function safeCodePoint(cp: number): string {
  if (!Number.isInteger(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return "\uFFFD";
  return String.fromCodePoint(cp);
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => safeCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, num) => safeCodePoint(parseInt(num, 10)))
    .replace(/&amp;/g, "&");
}

function readXmlAttr(attrs: string, name: string): string | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i");
  const match = re.exec(attrs);
  return match ? decodeXmlEntities(match[1] ?? match[2] ?? "") : undefined;
}

interface OfficeRelationship {
  id: string;
  type: string;
  target: string;
  external: boolean;
}

function parseRelationships(relsXml: string | undefined): Map<string, OfficeRelationship> {
  const map = new Map<string, OfficeRelationship>();
  if (!relsXml) return map;
  const relRe = /<Relationship\b([^>]*)\/?>/gi;
  let m: RegExpExecArray | null;
  while ((m = relRe.exec(relsXml)) !== null) {
    const attrs = m[1] ?? "";
    const id = readXmlAttr(attrs, "Id");
    const type = readXmlAttr(attrs, "Type") ?? "";
    const target = readXmlAttr(attrs, "Target") ?? "";
    const targetMode = readXmlAttr(attrs, "TargetMode") ?? "";
    if (!id || !target) continue;
    const external = targetMode.toLowerCase() === "external";
    map.set(id, { id, type, target, external });
  }
  return map;
}

function readCoreTitle(coreXml: string | undefined, fallback: string): string {
  if (!coreXml) return fallback;
  const m = /<dc:title\b[^>]*>([\s\S]*?)<\/dc:title>/i.exec(coreXml);
  const title = m ? decodeXmlEntities(m[1]).trim() : "";
  return title || fallback;
}

function stripFileExtension(fileName?: string): string {
  if (!fileName) return "";
  const clean = fileName.replace(/^.*[\\/]/, "").trim();
  const dot = clean.lastIndexOf(".");
  return (dot > 0 ? clean.slice(0, dot) : clean).trim();
}

function abbreviateLocator(prefix: string, suffix: string, maxLen = MAX_OFFICE_LOCATOR_CHARS): string {
  const full = prefix ? `${prefix} / ${suffix}` : suffix;
  if (full.length <= maxLen) return full;
  const budget = Math.max(8, maxLen - suffix.length - 4);
  const trimmedPrefix = prefix.slice(0, budget).trimEnd();
  return `${trimmedPrefix}… / ${suffix}`.slice(0, maxLen);
}

function splitQuoteWithinBudget(text: string, maxChars = MAX_OFFICE_PASSAGE_QUOTE_CHARS): string[] {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return [];
  if (normalized.length <= maxChars) return [normalized];
  const out: string[] = [];
  let remaining = normalized;
  while (remaining.length > maxChars) {
    let end = maxChars;
    if (/[\uD800-\uDBFF]/.test(remaining[end - 1])) end -= 1;
    out.push(remaining.slice(0, end).trimEnd());
    remaining = remaining.slice(end).trimStart();
  }
  if (remaining) out.push(remaining);
  return out;
}

function finalizeDocument(sheets: MindmapSheet[]): { document: MindmapDocument; bytes: number } {
  const doc = createDocument(sheets);
  const parsed = MindmapDocumentSchema.safeParse(doc);
  if (!parsed.success) {
    throw new Error(`Imported Office document failed schema validation: ${parsed.error.issues[0]?.message ?? "invalid structure"}`);
  }
  const invariantErrors = validateDocumentInvariants(parsed.data);
  if (invariantErrors.length > 0) {
    throw new Error(`Imported Office document violated invariants: ${invariantErrors[0]}`);
  }
  const bytes = new TextEncoder().encode(JSON.stringify(parsed.data)).byteLength;
  return { document: parsed.data, bytes };
}

// ============================================================================
// 1. DOCX Parser & Structural Importer
// ============================================================================

function parseDocxHeadingStyleMap(stylesXml: string | undefined): Map<string, number> {
  const map = new Map<string, number>();
  if (!stylesXml) return map;
  const styleRe = /<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/gi;
  let m: RegExpExecArray | null;
  while ((m = styleRe.exec(stylesXml)) !== null) {
    const styleId = readXmlAttr(m[1] ?? "", "w:styleId");
    if (!styleId) continue;
    const body = m[2] ?? "";
    const outlineMatch = /<w:outlineLvl\b[^>]*w:val="(\d+)"/i.exec(body);
    if (outlineMatch) {
      const lvl = Number(outlineMatch[1]) + 1;
      if (lvl >= 1 && lvl <= 6) {
        map.set(styleId, lvl);
        continue;
      }
    }
    const nameMatch = /<w:name\b[^>]*w:val="([^"]+)"/i.exec(body);
    const name = nameMatch ? nameMatch[1].trim() : "";
    const headingMatch = /^(?:heading|标题)\s*(\d)$/i.exec(name) ?? /^Heading(\d)$/i.exec(styleId);
    if (headingMatch) {
      const lvl = Number(headingMatch[1]);
      if (lvl >= 1 && lvl <= 6) map.set(styleId, lvl);
    }
  }
  return map;
}

function extractWordParagraphText(pXml: string): string {
  // Replace w:tab and w:br with readable separators before extracting <w:t> runs
  const withBreaks = pXml
    .replace(/<w:tab\b[^>]*\/?>/gi, "\t")
    .replace(/<w:(?:br|cr)\b[^>]*\/?>/gi, "\n");
  const chunks: string[] = [];
  const tokenRe = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|\n|\t/gi;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(withBreaks)) !== null) {
    if (m[0] === "\n" || m[0] === "\t") chunks.push(" ");
    else chunks.push(decodeXmlEntities(m[1] ?? ""));
  }
  return chunks.join("").replace(/\s+/g, " ").trim();
}

function detectDocxParagraphHeadingLevel(pXml: string, styleHeadingMap: Map<string, number>): number | null {
  const pPrMatch = /<w:pPr\b[^>]*>([\s\S]*?)<\/w:pPr>/i.exec(pXml);
  if (!pPrMatch) return null;
  const pPr = pPrMatch[1] ?? "";
  const outlineMatch = /<w:outlineLvl\b[^>]*w:val="(\d+)"/i.exec(pPr);
  if (outlineMatch) {
    const lvl = Number(outlineMatch[1]) + 1;
    if (lvl >= 1 && lvl <= 6) return lvl;
  }
  const pStyleMatch = /<w:pStyle\b[^>]*w:val="([^"]+)"/i.exec(pPr);
  if (pStyleMatch) {
    const styleId = pStyleMatch[1];
    if (styleHeadingMap.has(styleId)) return styleHeadingMap.get(styleId)!;
    const direct = /^(?:Heading|标题)\s*(\d)$/i.exec(styleId);
    if (direct) return Number(direct[1]);
  }
  return null;
}

/**
 * Extracts top-level blocks (`w:p` paragraphs and `w:tbl` tables) in document order from `<w:body>`.
 * Handles nested tables cleanly by tracking tag depth.
 */
function extractDocxBodyBlocks(bodyXml: string): Array<{ kind: "p" | "tbl"; xml: string }> {
  const blocks: Array<{ kind: "p" | "tbl"; xml: string }> = [];
  const tagRe = /<(\/?)w:(p|tbl)(?=\s|>|\/)[^>]*>/gi;
  let depth = 0;
  let blockKind: "p" | "tbl" | null = null;
  let blockStart = -1;
  let m: RegExpExecArray | null;

  while ((m = tagRe.exec(bodyXml)) !== null) {
    const closing = m[1] === "/";
    const tag = m[2].toLowerCase() as "p" | "tbl";
    const selfClosing = m[0].endsWith("/>");
    if (!closing) {
      if (depth === 0) {
        blockKind = tag;
        blockStart = m.index;
        if (selfClosing) {
          blocks.push({ kind: tag, xml: m[0] });
          blockKind = null;
          blockStart = -1;
          continue;
        }
      }
      if (!selfClosing) depth += 1;
    } else if (depth > 0) {
      depth -= 1;
      if (depth === 0 && blockKind && blockStart >= 0) {
        blocks.push({ kind: blockKind, xml: bodyXml.slice(blockStart, m.index + m[0].length) });
        blockKind = null;
        blockStart = -1;
      }
    }
  }
  return blocks;
}

function extractDirectXmlChildren(xml: string, tagName: string): string[] {
  const results: string[] = [];
  const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const tagRe = new RegExp(`<(\\/?)${escaped}(?=\\s|>|\\/)[^>]*>`, "gi");
  let depth = 0;
  let start = -1;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(xml)) !== null) {
    const closing = m[1] === "/";
    const selfClosing = m[0].endsWith("/>");
    if (!closing) {
      if (depth === 0) {
        if (selfClosing) {
          results.push(m[0]);
          continue;
        }
        start = m.index;
      }
      if (!selfClosing) depth += 1;
    } else if (depth > 0) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        results.push(xml.slice(start, m.index + m[0].length));
        start = -1;
      }
    }
  }
  return results;
}

function stripInnerXmlElement(xml: string, tagName: string): string {
  const innerMatches = extractDirectXmlChildren(xml, tagName);
  if (innerMatches.length === 0) return xml;
  let out = xml;
  for (const nested of innerMatches) {
    out = out.replace(nested, " ");
  }
  return out;
}

function extractDocxTableRows(tblXml: string): string[][] {
  const rows: string[][] = [];
  // Strip outer <w:tbl ...> and </w:tbl> so we only walk direct rows of this table,
  // preserving nested tables cleanly inside their enclosing cell rather than flattening them.
  const openEnd = tblXml.indexOf(">");
  const closeStart = tblXml.lastIndexOf("</w:tbl>");
  const innerTbl = openEnd >= 0 && closeStart > openEnd ? tblXml.slice(openEnd + 1, closeStart) : tblXml;

  for (const trXml of extractDirectXmlChildren(innerTbl, "w:tr")) {
    const trOpenEnd = trXml.indexOf(">");
    const trCloseStart = trXml.lastIndexOf("</w:tr>");
    const innerTr = trOpenEnd >= 0 && trCloseStart > trOpenEnd ? trXml.slice(trOpenEnd + 1, trCloseStart) : trXml;
    const cells: string[] = [];
    for (const tcXml of extractDirectXmlChildren(innerTr, "w:tc")) {
      const tcOpenEnd = tcXml.indexOf(">");
      const tcCloseStart = tcXml.lastIndexOf("</w:tc>");
      const innerTc = tcOpenEnd >= 0 && tcCloseStart > tcOpenEnd ? tcXml.slice(tcOpenEnd + 1, tcCloseStart) : tcXml;
      const nestedTables = extractDirectXmlChildren(innerTc, "w:tbl");
      const directTc = stripInnerXmlElement(innerTc, "w:tbl");
      const paras: string[] = [];
      for (const pXml of extractDirectXmlChildren(directTc, "w:p")) {
        const text = extractWordParagraphText(pXml);
        if (text) paras.push(text);
      }
      for (const nestedTbl of nestedTables) {
        const nestedRows = extractDocxTableRows(nestedTbl);
        for (const nr of nestedRows) {
          const line = nr.filter(Boolean).join(" · ");
          if (line) paras.push(`[${line}]`);
        }
      }
      cells.push(paras.join(" / "));
    }
    if (cells.some((c) => c.trim().length > 0)) rows.push(cells);
  }
  return rows;
}

export function parseDocxSource(
  zipBytes: Uint8Array,
  options: { fileName?: string; structure?: "mindmap" | "logic" } = {},
): OfficeParseResult {
  const parts = unzipOfficeXmlParts(zipBytes, "docx");
  const documentXml = parts["word/document.xml"];
  if (!documentXml) {
    throw new Error("Invalid .docx archive: missing word/document.xml");
  }

  const bodyMatch = /<w:body\b[^>]*>([\s\S]*?)<\/w:body>/i.exec(documentXml);
  const bodyXml = bodyMatch ? bodyMatch[1] : documentXml;
  const styleHeadingMap = parseDocxHeadingStyleMap(parts["word/styles.xml"]);
  const blocks = extractDocxBodyBlocks(bodyXml);

  const fallbackTitle = stripFileExtension(options.fileName) || "Word Document";
  const docTitle = readCoreTitle(parts["docProps/core.xml"], fallbackTitle);

  const warnings: string[] = [];
  const passages: OfficeCandidatePassage[] = [];
  const root = createTopic(generateId("docx-root"), docTitle);
  const headingStack: Array<{ level: number; topic: MindmapTopic; title: string }> = [
    { level: 0, topic: root, title: docTitle },
  ];
  let topicCount = 1;
  let headingCount = 0;
  let paraIndex = 0;
  let tableIndex = 0;
  let currentSection = "";

  const appendNote = (topic: MindmapTopic, addition: string) => {
    topic.note = {
      format: "markdown",
      text: topic.note?.text ? `${topic.note.text}\n\n${addition}` : addition,
    };
  };

  for (const block of blocks) {
    if (block.kind === "p") {
      const text = extractWordParagraphText(block.xml);
      if (!text) continue;
      paraIndex += 1;
      const headingLevel = detectDocxParagraphHeadingLevel(block.xml, styleHeadingMap);

      if (headingLevel !== null) {
        headingCount += 1;
        currentSection = text;
        while (headingStack.length > 1 && headingStack[headingStack.length - 1].level >= headingLevel) {
          headingStack.pop();
        }
        const parentEntry = headingStack[headingStack.length - 1];
        const depth = headingStack.length;
        if (topicCount < MAX_DOCUMENT_TOPICS && depth < MAX_TOPIC_DEPTH) {
          const node = createTopic(generateId("docx-h"), text.slice(0, 200));
          parentEntry.topic.children.push(node);
          topicCount += 1;
          headingStack.push({ level: headingLevel, topic: node, title: text });
        }
        for (const chunk of splitQuoteWithinBudget(text)) {
          passages.push({
            index: passages.length + 1,
            locator: abbreviateLocator(currentSection, `Para ${paraIndex}`),
            quote: chunk,
            sourceKind: "text",
            section: currentSection,
          });
        }
      } else {
        const currentParent = headingStack[headingStack.length - 1].topic;
        // If there are headings, attach paragraphs as notes (or concise child points when short);
        // if no headings exist at all, create structured paragraph nodes under root.
        if (headingCount === 0 && topicCount < MAX_DOCUMENT_TOPICS) {
          const titleSlice = text.length > 120 ? `${text.slice(0, 119).trimEnd()}…` : text;
          const node = createTopic(generateId("docx-p"), titleSlice);
          if (text.length > 120) appendNote(node, text);
          root.children.push(node);
          topicCount += 1;
        } else {
          appendNote(currentParent, text);
        }
        for (const chunk of splitQuoteWithinBudget(text)) {
          passages.push({
            index: passages.length + 1,
            locator: abbreviateLocator(currentSection, `Para ${paraIndex}`),
            quote: chunk,
            sourceKind: "text",
            ...(currentSection ? { section: currentSection } : {}),
          });
        }
      }
    } else if (block.kind === "tbl") {
      const rows = extractDocxTableRows(block.xml);
      if (rows.length === 0) continue;
      tableIndex += 1;
      const currentParent = headingStack[headingStack.length - 1].topic;
      const headers = rows[0];
      const dataRows = rows.length > 1 ? rows.slice(1) : rows;
      const tblLines = rows.map((r) => `| ${r.join(" | ")} |`).join("\n");
      appendNote(currentParent, tblLines);

      for (let rIdx = 0; rIdx < dataRows.length; rIdx += 1) {
        const row = dataRows[rIdx];
        const rowSummary =
          rows.length > 1
            ? row.map((cell, cIdx) => `${headers[cIdx] || `Col ${cIdx + 1}`}: ${cell}`).filter((s) => !s.endsWith(": ")).join(" | ")
            : row.join(" | ");
        if (!rowSummary.trim()) continue;
        for (const chunk of splitQuoteWithinBudget(rowSummary)) {
          passages.push({
            index: passages.length + 1,
            locator: abbreviateLocator(currentSection, `Table ${tableIndex} Row ${rIdx + 1}`),
            quote: chunk,
            sourceKind: "text",
            ...(currentSection ? { section: currentSection } : {}),
          });
        }
      }
    }
  }

  if (passages.length === 0) {
    warnings.push("No extractable text found in .docx (the document may be empty or contain only scanned images).");
  }

  const sheet = createSheet(generateId("docx-s"), docTitle, root, {
    structure: options.structure ?? "mindmap",
    direction: options.structure === "logic" ? "leftRight" : "bilateral",
  });
  const { document, bytes } = finalizeDocument([sheet]);
  return {
    format: "docx",
    title: docTitle,
    unitCount: Math.max(1, headingCount || passages.length),
    passages,
    warnings,
    document,
    documentJsonBytes: bytes,
  };
}

export function importFromDocx(
  zipBytes: Uint8Array,
  options: { fileName?: string; structure?: "mindmap" | "logic" } = {},
): MindmapDocument {
  return parseDocxSource(zipBytes, options).document;
}

// ============================================================================
// 2. PPTX Parser & Structural Importer
// ============================================================================

function extractDrawingParagraphs(xml: string): string[] {
  const paragraphs: string[] = [];
  const pRe = /<a:p\b[^>]*>([\s\S]*?)<\/a:p>/gi;
  let pm: RegExpExecArray | null;
  while ((pm = pRe.exec(xml)) !== null) {
    const runs: string[] = [];
    const tRe = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>|<a:br\b[^>]*\/?>/gi;
    let tm: RegExpExecArray | null;
    while ((tm = tRe.exec(pm[1] ?? "")) !== null) {
      if (tm[0].startsWith("<a:br")) runs.push(" ");
      else runs.push(decodeXmlEntities(tm[1] ?? ""));
    }
    const line = runs.join("").replace(/\s+/g, " ").trim();
    if (line) paragraphs.push(line);
  }
  return paragraphs;
}

function extractPptxSlideContent(slideXml: string): { title: string; bullets: string[] } {
  let title = "";
  const bullets: string[] = [];
  const spRe = /<p:sp\b[^>]*>([\s\S]*?)<\/p:sp>/gi;
  let m: RegExpExecArray | null;
  while ((m = spRe.exec(slideXml)) !== null) {
    const spXml = m[1] ?? "";
    const isTitleShape = /<p:ph\b[^>]*type="(?:title|ctrTitle)"/i.test(spXml);
    const paras = extractDrawingParagraphs(spXml);
    if (paras.length === 0) continue;
    if (isTitleShape && !title) {
      title = paras.join(" ");
    } else {
      bullets.push(...paras);
    }
  }
  // Also extract text inside graphicFrame tables (<a:tbl>) if present
  const tblRe = /<a:tbl\b[^>]*>([\s\S]*?)<\/a:tbl>/gi;
  let tblMatch: RegExpExecArray | null;
  while ((tblMatch = tblRe.exec(slideXml)) !== null) {
    const trRe = /<a:tr\b[^>]*>([\s\S]*?)<\/a:tr>/gi;
    let trm: RegExpExecArray | null;
    while ((trm = trRe.exec(tblMatch[1] ?? "")) !== null) {
      const cells: string[] = [];
      const tcRe = /<a:tc\b[^>]*>([\s\S]*?)<\/a:tc>/gi;
      let tcm: RegExpExecArray | null;
      while ((tcm = tcRe.exec(trm[1] ?? "")) !== null) {
        const txt = extractDrawingParagraphs(tcm[1] ?? "").join(" ");
        if (txt) cells.push(txt);
      }
      if (cells.length > 0) bullets.push(cells.join(" | "));
    }
  }
  if (!title && bullets.length > 0) {
    title = bullets.shift()!;
  }
  return { title, bullets };
}

function extractPptxNotesParagraphs(notesXml: string): string[] {
  const paras: string[] = [];
  const spRe = /<p:sp\b[^>]*>([\s\S]*?)<\/p:sp>/gi;
  let m: RegExpExecArray | null;
  while ((m = spRe.exec(notesXml)) !== null) {
    const spXml = m[1] ?? "";
    // Skip slide-number placeholder (`type="sldNum"`) so speaker notes only contain human text
    if (/<p:ph\b[^>]*type="sldNum"/i.test(spXml)) continue;
    paras.push(...extractDrawingParagraphs(spXml));
  }
  return paras;
}

export function parsePptxSource(
  zipBytes: Uint8Array,
  options: { fileName?: string; structure?: "logic" | "timeline" } = {},
): OfficeParseResult {
  const parts = unzipOfficeXmlParts(zipBytes, "pptx");
  const presentationXml = parts["ppt/presentation.xml"];
  if (!presentationXml) {
    throw new Error("Invalid .pptx archive: missing ppt/presentation.xml");
  }

  const presRels = parseRelationships(parts["ppt/_rels/presentation.xml.rels"]);
  const orderedSlidePaths: string[] = [];
  const sldIdRe = /<p:sldId\b([^>]*)\/?>/gi;
  let sm: RegExpExecArray | null;
  while ((sm = sldIdRe.exec(presentationXml)) !== null) {
    const relId = readXmlAttr(sm[1] ?? "", "r:id");
    if (!relId) continue;
    const rel = presRels.get(relId);
    if (!rel || rel.external) continue;
    const resolved = resolveOfficeRelTarget("ppt/presentation.xml", rel.target);
    if (resolved && parts[resolved]) {
      orderedSlidePaths.push(resolved);
    }
  }

  // Fallback if sldIdLst was missing or empty: sort slide*.xml numerically
  if (orderedSlidePaths.length === 0) {
    const fallbackSlides = Object.keys(parts)
      .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
      .sort((a, b) => {
        const na = Number(/slide(\d+)\.xml$/i.exec(a)?.[1] ?? 0);
        const nb = Number(/slide(\d+)\.xml$/i.exec(b)?.[1] ?? 0);
        return na - nb;
      });
    orderedSlidePaths.push(...fallbackSlides);
  }

  const fallbackTitle = stripFileExtension(options.fileName) || "Presentation";
  const deckTitle = readCoreTitle(parts["docProps/core.xml"], fallbackTitle);
  const root = createTopic(generateId("pptx-root"), deckTitle);
  const warnings: string[] = [];
  const passages: OfficeCandidatePassage[] = [];
  let topicCount = 1;
  let imageOnlySlides = 0;

  for (let idx = 0; idx < orderedSlidePaths.length; idx += 1) {
    const slidePath = orderedSlidePaths[idx];
    const slideNumber = idx + 1;
    const slideXml = parts[slidePath];
    const { title, bullets } = extractPptxSlideContent(slideXml);

    // Resolve speaker notes strictly via this slide's own `.rels` part (handles mismatched numbering!)
    const slideFileName = slidePath.slice(slidePath.lastIndexOf("/") + 1);
    const slideRelsPath = `ppt/slides/_rels/${slideFileName}.rels`;
    const slideRels = parseRelationships(parts[slideRelsPath]);
    let notesParas: string[] = [];
    for (const rel of slideRels.values()) {
      if (rel.external) continue;
      if (/notesSlide/i.test(rel.type) || /notesSlides\/notesSlide\d+\.xml$/i.test(rel.target)) {
        const resolvedNotes = resolveOfficeRelTarget(slidePath, rel.target);
        if (resolvedNotes && parts[resolvedNotes]) {
          notesParas = extractPptxNotesParagraphs(parts[resolvedNotes]);
          break;
        }
      }
    }

    if (!title && bullets.length === 0 && notesParas.length === 0) {
      imageOnlySlides += 1;
    }

    const slideHeading = title || `Slide ${slideNumber}`;
    const slideNode = createTopic(generateId("pptx-s"), slideHeading.slice(0, 200));
    if (notesParas.length > 0) {
      slideNode.note = { format: "markdown", text: notesParas.join("\n\n") };
    }

    if (topicCount < MAX_DOCUMENT_TOPICS) {
      root.children.push(slideNode);
      topicCount += 1;
      for (const bullet of bullets) {
        if (topicCount >= MAX_DOCUMENT_TOPICS) break;
        slideNode.children.push(createTopic(generateId("pptx-b"), bullet.slice(0, 200)));
        topicCount += 1;
      }
    }

    // Emit candidate passages for slide body + speaker notes with exact presentation slide order
    const slideBodyLines = [title, ...bullets].filter(Boolean);
    for (let pIdx = 0; pIdx < slideBodyLines.length; pIdx += 1) {
      for (const chunk of splitQuoteWithinBudget(slideBodyLines[pIdx])) {
        passages.push({
          index: passages.length + 1,
          locator: abbreviateLocator(`Slide ${slideNumber}`, `Para ${pIdx + 1}`),
          quote: chunk,
          sourceKind: "text",
          section: `Slide ${slideNumber}`,
        });
      }
    }
    for (let nIdx = 0; nIdx < notesParas.length; nIdx += 1) {
      for (const chunk of splitQuoteWithinBudget(notesParas[nIdx])) {
        passages.push({
          index: passages.length + 1,
          locator: abbreviateLocator(`Slide ${slideNumber} (Notes)`, `Para ${nIdx + 1}`),
          quote: chunk,
          sourceKind: "text",
          section: `Slide ${slideNumber} (Notes)`,
        });
      }
    }
  }

  if (imageOnlySlides > 0) {
    warnings.push(`${imageOnlySlides} slide(s) contained no extractable text (possibly image-only slides).`);
  }
  if (passages.length === 0) {
    warnings.push("No extractable text found in .pptx.");
  }

  const sheet = createSheet(generateId("pptx-sh"), deckTitle, root, {
    structure: options.structure ?? "logic",
    direction: "leftRight",
  });
  const { document, bytes } = finalizeDocument([sheet]);
  return {
    format: "pptx",
    title: deckTitle,
    unitCount: orderedSlidePaths.length,
    passages,
    warnings,
    document,
    documentJsonBytes: bytes,
  };
}

export function importFromPptx(
  zipBytes: Uint8Array,
  options: { fileName?: string; structure?: "logic" | "timeline" } = {},
): MindmapDocument {
  return parsePptxSource(zipBytes, options).document;
}

// ============================================================================
// 3. XLSX Parser & Structural Importer
// ============================================================================

const BUILTIN_DATE_NUMFMTS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);
const BUILTIN_PERCENT_NUMFMTS = new Set([9, 10]);

interface XlsxStyleFormat {
  kind: "general" | "percent" | "date";
  formatCode?: string;
}

function classifyExcelFormatCode(numFmtId: number, customCode?: string): XlsxStyleFormat {
  if (BUILTIN_PERCENT_NUMFMTS.has(numFmtId)) return { kind: "percent" };
  if (BUILTIN_DATE_NUMFMTS.has(numFmtId)) return { kind: "date" };
  if (!customCode) return { kind: "general" };
  // Strip quoted literal text & bracketed locale/color tokens before inspecting format tokens
  const stripped = customCode.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "");
  if (stripped.includes("%")) return { kind: "percent", formatCode: customCode };
  if (/[ymdhs]/i.test(stripped) && !/[#0]/.test(stripped)) {
    return { kind: "date", formatCode: customCode };
  }
  return { kind: "general", formatCode: customCode };
}

function parseXlsxStyles(stylesXml: string | undefined): XlsxStyleFormat[] {
  if (!stylesXml) return [];
  const customFmtMap = new Map<number, string>();
  const numFmtRe = /<numFmt\b([^>]*)\/?>/gi;
  let nm: RegExpExecArray | null;
  while ((nm = numFmtRe.exec(stylesXml)) !== null) {
    const id = Number(readXmlAttr(nm[1] ?? "", "numFmtId"));
    const code = readXmlAttr(nm[1] ?? "", "formatCode");
    if (Number.isInteger(id) && code) customFmtMap.set(id, code);
  }

  const cellXfsMatch = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/i.exec(stylesXml);
  if (!cellXfsMatch) return [];
  const formats: XlsxStyleFormat[] = [];
  const xfRe = /<xf\b([^>]*)(?:\/>|>[\s\S]*?<\/xf>)/gi;
  let xm: RegExpExecArray | null;
  while ((xm = xfRe.exec(cellXfsMatch[1] ?? "")) !== null) {
    const numFmtId = Number(readXmlAttr(xm[1] ?? "", "numFmtId") ?? 0);
    formats.push(classifyExcelFormatCode(numFmtId, customFmtMap.get(numFmtId)));
  }
  return formats;
}

function parseXlsxSharedStrings(sstXml: string | undefined): string[] {
  if (!sstXml) return [];
  const strings: string[] = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/gi;
  let m: RegExpExecArray | null;
  while ((m = siRe.exec(sstXml)) !== null) {
    const runs: string[] = [];
    const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/gi;
    let tm: RegExpExecArray | null;
    while ((tm = tRe.exec(m[1] ?? "")) !== null) {
      runs.push(decodeXmlEntities(tm[1] ?? ""));
    }
    strings.push(runs.join(""));
  }
  return strings;
}

function formatExcelSerialDate(serial: number, date1904: boolean): string {
  if (!Number.isFinite(serial) || serial < 0 || serial > 2_958_465) return String(serial);
  // Excel 1900 system has the intentional Lotus 1-2-3 1900-02-29 leap bug for serial >= 60.
  const baseUtcMs = date1904
    ? Date.UTC(1904, 0, 1)
    : Date.UTC(1899, 11, 30);
  const adjustedDays = !date1904 && serial < 60 ? serial + 1 : serial;
  const wholeDays = Math.floor(adjustedDays);
  const dt = new Date(baseUtcMs + wholeDays * 86_400_000);
  const y = dt.getUTCFullYear();
  const mo = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${mo}-${d}`;
}

function excelColLettersToIndex(letters: string): number {
  let idx = 0;
  for (let i = 0; i < letters.length; i += 1) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}

function indexToExcelColLetters(index: number): string {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

interface ParsedWorksheetRow {
  rowNumber: number;
  cells: Map<number, { ref: string; display: string; kind: TopicProperty["kind"] }>;
  minCol: number;
  maxCol: number;
}

function parseXlsxWorksheetRows(
  sheetXml: string,
  sharedStrings: string[],
  styles: XlsxStyleFormat[],
  date1904: boolean,
  warnings: string[],
  sheetName: string,
): ParsedWorksheetRow[] {
  const rows: ParsedWorksheetRow[] = [];
  let missingFormulaCacheCount = 0;

  const rowRe = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/gi;
  let rm: RegExpExecArray | null;
  let fallbackRowNum = 0;
  while ((rm = rowRe.exec(sheetXml)) !== null) {
    const rowNumber = Number(readXmlAttr(rm[1] ?? "", "r") ?? fallbackRowNum + 1);
    fallbackRowNum = rowNumber;
    const cells = new Map<number, { ref: string; display: string; kind: TopicProperty["kind"] }>();
    let minCol = Number.POSITIVE_INFINITY;
    let maxCol = -1;

    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/gi;
    let cm: RegExpExecArray | null;
    let fallbackCol = 0;
    while ((cm = cellRe.exec(rm[2] ?? "")) !== null) {
      const attrs = cm[1] ?? "";
      const body = cm[2] ?? "";
      const refAttr = readXmlAttr(attrs, "r");
      const colMatch = refAttr ? /^([A-Z]+)(\d+)$/i.exec(refAttr) : null;
      const colIdx = colMatch ? excelColLettersToIndex(colMatch[1].toUpperCase()) : fallbackCol;
      fallbackCol = colIdx + 1;
      const cellRef = refAttr?.toUpperCase() || `${indexToExcelColLetters(colIdx)}${rowNumber}`;
      const cellType = readXmlAttr(attrs, "t") ?? "n";
      const styleIdx = Number(readXmlAttr(attrs, "s") ?? -1);
      const hasFormula = /<f\b/i.test(body);
      const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/i.exec(body);
      const rawV = vMatch ? decodeXmlEntities(vMatch[1] ?? "").trim() : "";

      let display = "";
      let kind: TopicProperty["kind"] = "text";

      if (!rawV && cellType !== "inlineStr" && !hasFormula) continue;
      if (cellType === "s") {
        const sIdx = Number(rawV);
        display = Number.isInteger(sIdx) && sharedStrings[sIdx] !== undefined ? sharedStrings[sIdx] : "";
      } else if (cellType === "inlineStr") {
        const runs: string[] = [];
        const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/gi;
        let tm: RegExpExecArray | null;
        while ((tm = tRe.exec(body)) !== null) runs.push(decodeXmlEntities(tm[1] ?? ""));
        display = runs.join("");
      } else if (cellType === "b") {
        display = rawV === "1" ? "TRUE" : "FALSE";
      } else if (cellType === "str" || cellType === "e") {
        display = rawV;
      } else {
        if (hasFormula && !rawV) {
          missingFormulaCacheCount += 1;
          display = "";
        } else if (rawV) {
          const num = Number(rawV);
          const style = styleIdx >= 0 ? styles[styleIdx] : undefined;
          if (Number.isFinite(num) && style?.kind === "percent") {
            const pct = Number((num * 100).toFixed(2));
            display = `${pct}%`;
            kind = "number";
          } else if (Number.isFinite(num) && style?.kind === "date") {
            display = formatExcelSerialDate(num, date1904);
            kind = "date";
          } else if (Number.isFinite(num)) {
            display = String(Number(num.toFixed(6)));
            kind = "number";
          } else {
            display = rawV;
          }
        }
      }

      const trimmed = display.replace(/\s+/g, " ").trim();
      if (trimmed) {
        cells.set(colIdx, { ref: cellRef, display: trimmed, kind });
        if (colIdx < minCol) minCol = colIdx;
        if (colIdx > maxCol) maxCol = colIdx;
      }
    }

    if (cells.size > 0) {
      rows.push({ rowNumber, cells, minCol, maxCol });
    }
  }

  if (missingFormulaCacheCount > 0) {
    warnings.push(
      `Sheet "${sheetName}" has ${missingFormulaCacheCount} formula cell(s) without cached values; recalculate and save in Excel/LibreOffice to include their results.`,
    );
  }
  return rows;
}

export function parseXlsxSource(
  zipBytes: Uint8Array,
  options: {
    fileName?: string;
    structure?: "treeTable" | "matrix";
    selectedSheets?: string[];
    headerRow?: number;
  } = {},
): OfficeParseResult {
  const parts = unzipOfficeXmlParts(zipBytes, "xlsx");
  const workbookXml = parts["xl/workbook.xml"];
  if (!workbookXml) {
    throw new Error("Invalid .xlsx archive: missing xl/workbook.xml");
  }

  const date1904 = /<workbookPr\b[^>]*date1904="(?:1|true)"/i.test(workbookXml);
  const workbookRels = parseRelationships(parts["xl/_rels/workbook.xml.rels"]);
  const sharedStrings = parseXlsxSharedStrings(parts["xl/sharedStrings.xml"]);
  const styles = parseXlsxStyles(parts["xl/styles.xml"]);

  interface SheetEntry {
    name: string;
    path: string;
  }
  const sheetEntries: SheetEntry[] = [];
  const sheetRe = /<sheet\b([^>]*)\/?>/gi;
  let sm: RegExpExecArray | null;
  while ((sm = sheetRe.exec(workbookXml)) !== null) {
    const attrs = sm[1] ?? "";
    const name = readXmlAttr(attrs, "name") || `Sheet ${sheetEntries.length + 1}`;
    const relId = readXmlAttr(attrs, "r:id");
    if (!relId) continue;
    const rel = workbookRels.get(relId);
    if (!rel || rel.external) continue;
    const resolved = resolveOfficeRelTarget("xl/workbook.xml", rel.target);
    if (resolved && parts[resolved]) {
      sheetEntries.push({ name, path: resolved });
    }
  }

  const fallbackTitle = stripFileExtension(options.fileName) || "Workbook";
  const workbookTitle = readCoreTitle(parts["docProps/core.xml"], fallbackTitle);
  const warnings: string[] = [];
  const passages: OfficeCandidatePassage[] = [];
  const mindmapSheets: MindmapSheet[] = [];
  const sheetStructure: MindmapStructure = options.structure ?? "treeTable";

  const allSheetNames = sheetEntries.map((entry) => entry.name);
  const selectedSet = options.selectedSheets ? new Set(options.selectedSheets) : null;
  const effectiveEntries = selectedSet ? sheetEntries.filter((entry) => selectedSet.has(entry.name)) : sheetEntries;
  if (effectiveEntries.length === 0) warnings.push("No readable worksheets match the selection.");
  else if (selectedSet && effectiveEntries.length !== selectedSet.size) warnings.push("Some selected worksheets were not found.");

  if (effectiveEntries.length > MAX_SHEETS_PER_DOCUMENT) {
    warnings.push(
      `Workbook contains ${effectiveEntries.length} sheets; direct map import includes the first ${MAX_SHEETS_PER_DOCUMENT} sheets.`,
    );
  }

  let totalTopics = 0;
  for (let sIdx = 0; sIdx < effectiveEntries.length; sIdx += 1) {
    const entry = effectiveEntries[sIdx];
    const rows = parseXlsxWorksheetRows(parts[entry.path], sharedStrings, styles, date1904, warnings, entry.name);
    if (rows.length === 0) {
      warnings.push(`Sheet "${entry.name}" is empty.`);
      continue;
    }

    const headerIndex = options.headerRow === undefined
      ? (rows.length === 1 ? -1 : 0)
      : rows.findIndex((row) => row.rowNumber === options.headerRow);
    if (options.headerRow !== undefined && (headerIndex < 0 || headerIndex === rows.length - 1)) {
      warnings.push(`Sheet "${entry.name}": header row ${options.headerRow} is empty, missing, or has no data below it. No rows imported.`);
      continue;
    }
    const headers = rows[headerIndex]?.cells;
    const dataRows = rows.slice(headerIndex + 1);
    const cappedRowCount = Math.min(dataRows.length, MAX_XLSX_DIRECT_ROWS);
    const includeSheet = mindmapSheets.length < MAX_SHEETS_PER_DOCUMENT;
    if (includeSheet && dataRows.length > cappedRowCount) {
      warnings.push(
        `Sheet "${entry.name}" has ${dataRows.length} data rows; direct map covers rows 1–${cappedRowCount} (worksheet rows ${dataRows[0].rowNumber}–${dataRows[cappedRowCount - 1].rowNumber}). Remaining rows are available only as candidate passages.`,
      );
    }

    let omittedCells = 0;
    let firstOmitted = "";
    let truncatedFields = 0;
    const directField = (text: string, limit: number) => {
      if (text.length <= limit) return text;
      truncatedFields += 1;
      return text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "");
    };
    const root = createTopic(generateId("xlsx-root"), entry.name.slice(0, 160));
    totalTopics += 1;

    for (let rIdx = 0; rIdx < dataRows.length; rIdx += 1) {
      const row = dataRows[rIdx];
      const cols = [...row.cells.keys()].sort((a, b) => a - b);
      if (cols.length === 0) continue;

      const startRef = `${indexToExcelColLetters(row.minCol)}${row.rowNumber}`;
      const endRef = `${indexToExcelColLetters(row.maxCol)}${row.rowNumber}`;
      const rangeLoc = startRef === endRef ? `${entry.name}!${startRef}` : `${entry.name}!${startRef}:${endRef}`;

      // Build candidate passage for every row (bounded quote & locator)
      const pairs = cols.map((colIdx) => {
        const cell = row.cells.get(colIdx)!;
        const header = headers?.get(colIdx)?.display;
        return header ? `${header}: ${cell.display}` : cell.display;
      });
      for (const chunk of splitQuoteWithinBudget(pairs.join(" | "))) {
        passages.push({
          index: passages.length + 1,
          locator: rangeLoc.length <= MAX_OFFICE_LOCATOR_CHARS ? rangeLoc : abbreviateLocator(entry.name, `${startRef}:${endRef}`),
          quote: chunk,
          sourceKind: "text",
          section: entry.name,
        });
      }

      // Direct structural sheet node (up to MAX_XLSX_DIRECT_ROWS per sheet and MAX_SHEETS_PER_DOCUMENT)
      if (includeSheet && rIdx < cappedRowCount && totalTopics < MAX_DOCUMENT_TOPICS) {
        const firstCol = cols[0];
        const titleCell = row.cells.get(firstCol)!;
        const rowTopic = createTopic(generateId("xlsx-r"), directField(titleCell.display, 160));
        if (cols.length > 9) {
          omittedCells += cols.length - 9;
          firstOmitted ||= row.cells.get(cols[9])!.ref;
        }
        const properties: TopicProperty[] = [];
        for (const colIdx of cols.slice(1, 9)) {
          const cell = row.cells.get(colIdx)!;
          const key = directField(headers?.get(colIdx)?.display || indexToExcelColLetters(colIdx), 40);
          properties.push({
            key,
            value: directField(cell.display, 120),
            ...(cell.kind ? { kind: cell.kind } : {}),
          });
        }
        if (properties.length > 0) rowTopic.properties = properties;
        root.children.push(rowTopic);
        totalTopics += 1;
      }
    }

    if (omittedCells) {
      warnings.push(`Sheet "${entry.name}": ${omittedCells} nonempty cell(s) starting at ${firstOmitted} omitted from the map (one title and 8 properties per row). Values are available in candidate passages.`);
    }
    if (truncatedFields) {
      warnings.push(`Sheet "${entry.name}": ${truncatedFields} map field(s) truncated (title 160, key 40, value 120 characters). Full values are available in candidate passages.`);
    }
    if (includeSheet) {
      mindmapSheets.push(
        createSheet(generateId("xlsx-sh"), entry.name.slice(0, 120), root, {
          structure: sheetStructure,
          direction: "topDown",
        }),
      );
    }
  }

  if (mindmapSheets.length === 0) {
    mindmapSheets.push(
      createSheet(generateId("xlsx-sh"), workbookTitle, createTopic(generateId("xlsx-empty"), workbookTitle), {
        structure: sheetStructure,
        direction: "topDown",
      }),
    );
  }

  const { document, bytes } = finalizeDocument(mindmapSheets);
  return {
    format: "xlsx",
    title: workbookTitle,
    unitCount: effectiveEntries.length,
    passages,
    warnings,
    sheetNames: allSheetNames,
    document,
    documentJsonBytes: bytes,
  };
}

export function importFromXlsx(
  zipBytes: Uint8Array,
  options: {
    fileName?: string;
    structure?: "treeTable" | "matrix";
    selectedSheets?: string[];
    headerRow?: number;
  } = {},
): MindmapDocument {
  return parseXlsxSource(zipBytes, options).document;
}

export function parseOfficeSource(
  zipBytes: Uint8Array,
  format: OfficeFormat,
  options: OfficeParseOptions = {},
): OfficeParseResult {
  if (format === "docx") {
    const structure = options.structure === "logic" ? "logic" : "mindmap";
    return parseDocxSource(zipBytes, { fileName: options.fileName, structure });
  }
  if (format === "pptx") {
    const structure = options.structure === "timeline" ? "timeline" : "logic";
    return parsePptxSource(zipBytes, { fileName: options.fileName, structure });
  }
  const structure = options.structure === "matrix" ? "matrix" : "treeTable";
  return parseXlsxSource(zipBytes, {
    fileName: options.fileName,
    structure,
    selectedSheets: options.selectedSheets,
    headerRow: options.headerRow,
  });
}
