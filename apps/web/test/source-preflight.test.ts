import { MAX_OFFICE_ZIP_BYTES } from "@mindmap/core";
import { describe, expect, it, vi } from "vitest";
import { getWebMessages } from "../src/i18n.js";
import {
  appendNamedSourceFile, buildSourceTaskSession, createNamedSource, MAX_SOURCE_CHARS, parseNamedSourceFile,
  selectBalancedPassages, selectRelevantPassages, sourcePassages,
  splitSourceText, updateNamedSourceText, type NamedSourceDraft,
} from "../src/sources/preflight.js";
import { MAX_PDF_SOURCE_BYTES, parsePdfSourceBytes } from "../src/sources/pdf-source.js";

const draft = (text: string, name = "Interview"): NamedSourceDraft => ({ ...createNamedSource(), name, text, selected: [0] });

function buildTwoPagePdfBytes(page1Text: string, page2Text: string): Uint8Array<ArrayBuffer> {
  const esc = (s: string) => s.replace(/([\\()])/g, "\\$1");
  const stream1 = `BT /F1 12 Tf 40 740 Td (${esc(page1Text)}) Tj ET`;
  const stream2 = `BT /F1 12 Tf 40 740 Td (${esc(page2Text)}) Tj ET`;
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>\nendobj\n",
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    `6 0 obj\n<< /Length ${stream1.length} >>\nstream\n${stream1}\nendstream\nendobj\n`,
    `7 0 obj\n<< /Length ${stream2.length} >>\nstream\n${stream2}\nendstream\nendobj\n`,
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(out.length);
    out += obj;
  }
  const xrefOffset = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i += 1) {
    out += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

describe("named-source preflight", () => {
  it.each(["txt", "md", "srt", "vtt"])("checks every normalized character of .%s before creating evidence", async (ext) => {
    const header = ext === "srt" ? "1\n00:12:34,000 --> 00:12:40,000\n" : ext === "vtt" ? "WEBVTT\n\n00:12:34.000 --> 00:12:40.000\n" : "";
    const load = (text: string) => parseNamedSourceFile(new File(["\uFEFF", text.replaceAll("\n", "\r\n")], `notes.${ext}`), []);
    for (const length of [MAX_SOURCE_CHARS - 1, MAX_SOURCE_CHARS]) {
      const text = header + "图".repeat(length - header.length - 2) + "😀";
      const parsed = await load(text);
      expect(parsed.text === text).toBe(true);
      const passages = sourcePassages(parsed);
      expect(passages.map((passage) => passage.quote).join("") === text.slice(header.length)).toBe(true);
      if (header) expect(passages.at(-1)?.locator).toContain("12:34");
    }
    await expect(load("a".repeat(MAX_SOURCE_CHARS) + "!")).rejects.toThrow(getWebMessages().sources.tooLarge);
  });

  it("rejects oversized text and Office bytes without buffering files", async () => {
    for (const [name, size] of [["notes.txt", 3 * MAX_SOURCE_CHARS + 4], ["notes.docx", MAX_OFFICE_ZIP_BYTES + 1]] as const) {
      const file = new File([], name);
      Object.defineProperty(file, "size", { value: size });
      const readText = vi.spyOn(file, "text");
      const readBuffer = vi.spyOn(file, "arrayBuffer");
      await expect(parseNamedSourceFile(file, [])).rejects.toThrow(getWebMessages().sources.tooLarge);
      expect(readText).not.toHaveBeenCalled();
      expect(readBuffer).not.toHaveBeenCalled();
    }
  });

  it("retains a long tail and surrogate pairs at the passage boundary", () => {
    const text = "a".repeat(799) + "😀" + "b".repeat(1_100) + " unique last statement";
    const passages = splitSourceText(text);
    expect(passages.join("")).toBe(text);
    expect(passages.every((passage) => passage.length <= 800 && !/[\uD800-\uDBFF]$/.test(passage))).toBe(true);
    expect(passages.at(-1)).toContain("unique last statement");
  });

  it("keeps same-name sources separate and represents zero selected coverage explicitly", async () => {
    const first = draft("First source statement");
    const second = draft("Contradictory statement");
    const session = await buildSourceTaskSession([first, second], "What should we prioritize?", "map", "sources_only");
    expect(session.sourcePassages.map((passage) => passage.quote)).toEqual([first.text, second.text]);
    expect(new Set(session.sourcePassages.map((passage) => passage.id)).size).toBe(2);
    expect(new Set(session.task.sources.map((source) => source.sourceId)).size).toBe(2);
    const zero = await buildSourceTaskSession([first, { ...second, selected: [] }], "Compare these sources", "map", "sources_only");
    expect(zero.task.sources[1]).toMatchObject({ selectedPassageIds: [], availablePassageCount: 1 });
    expect(zero.sourcePassages).toHaveLength(1);
    await expect(buildSourceTaskSession([{ ...first, selected: [] }], "Question", "map", "sources_only"))
      .rejects.toMatchObject({ code: "SOURCE_TASK_RESTORE_REQUIRED" });
  });

  it("fails on oversized selection and escaped prompt payloads instead of silently slicing", async () => {
    const material = draft(Array.from({ length: 25 }, (_, index) => `Paragraph ${index}`).join("\n\n"));
    material.selected = Array.from({ length: 25 }, (_, index) => index);
    await expect(buildSourceTaskSession([material], "Question", "map", "sources_only"))
      .rejects.toMatchObject({ code: "SOURCE_BUDGET_EXCEEDED" });
    const escaped = draft(Array.from({ length: 24 }, () => '"'.repeat(800)).join("\n\n"));
    escaped.selected = Array.from({ length: 24 }, (_, index) => index);
    await expect(buildSourceTaskSession([escaped], "Question", "map", "sources_only"))
      .rejects.toMatchObject({ code: "SOURCE_BUDGET_EXCEEDED" });
    expect(sourcePassages(material)).toHaveLength(25);
  });

  it("balances a short source against a longer one only when explicitly requested", () => {
    const long = draft(Array.from({ length: 30 }, (_, index) => `Long ${index}`).join("\n\n"));
    const short = draft("Only counterexample", "Report");
    const balanced = selectBalancedPassages([long, short]);
    expect(balanced[1].selected).toEqual([0]);
    expect(balanced.reduce((total, source) => total + source.selected.length, 0)).toBe(24);
    expect(long.selected).toEqual([0]);
  });

  it("editing one source preserves another source's manual selection and identity", () => {
    const first = draft("One\n\nTwo");
    const second = { ...draft("A\n\nB\n\nC", "Report"), selected: [2] };
    const edited = updateNamedSourceText([first, second], first.sourceId, "New one\n\nNew two");
    expect(edited[0].versionId).not.toBe(first.versionId);
    expect(edited[0].sourceId).toBe(first.sourceId);
    expect(edited[0].selected).toEqual([0, 1]);
    expect(edited[1]).toBe(second);
    expect(edited[1].selected).toEqual([2]);
  });

  it("rejects bad selection indices and long questions without altering the draft", async () => {
    const material = { ...draft("One"), selected: [99] };
    await expect(buildSourceTaskSession([material], "Question", "map", "sources_only")).rejects.toThrow("SOURCE_SELECTION_INVALID");
    await expect(buildSourceTaskSession([draft("One")], "x".repeat(2_001), "map", "sources_only")).rejects.toThrow("SOURCE_QUESTION_REQUIRED");
    expect(material.selected).toEqual([99]);
  });

  it("extracts client-side PDF passages with exact p.N locators and rejects oversized or invalid PDFs", async () => {
    const oversizedPdf = new File([], "oversized.pdf");
    Object.defineProperty(oversizedPdf, "size", { value: MAX_PDF_SOURCE_BYTES + 1 });
    const readBuf = vi.spyOn(oversizedPdf, "arrayBuffer");
    await expect(parseNamedSourceFile(oversizedPdf, [])).rejects.toThrow(getWebMessages().sources.tooLarge);
    expect(readBuf).not.toHaveBeenCalled();

    await expect(parsePdfSourceBytes(new TextEncoder().encode("not a pdf"))).rejects.toThrow(
      getWebMessages().sources.pdfInvalidOrEncrypted,
    );

    const pdfBytes = buildTwoPagePdfBytes(
      "Executive Summary: Baseline retention is 42% in Q1.",
      "Deep Appendix: Enterprise SLA latency cap is 35ms p99 with $0.18/GB egress.",
    );

    const parsedDraft = await parseNamedSourceFile(
      new File([pdfBytes], "Architecture-Report.pdf", { type: "application/pdf" }),
      [],
    );
    expect(parsedDraft.sourceFormat).toBe("pdf");
    const passages = sourcePassages(parsedDraft);
    expect(passages.length).toBeGreaterThanOrEqual(2);
    expect(passages[0]).toMatchObject({ sourceKind: "pdf", locator: expect.stringMatching(/^p\.1/) });
    expect(passages[0].quote).toContain("Baseline retention is 42%");
    expect(passages.at(-1)).toMatchObject({ sourceKind: "pdf", locator: expect.stringMatching(/^p\.2/) });
    expect(passages.at(-1)?.quote).toContain("Enterprise SLA latency cap is 35ms p99");

    const session = await buildSourceTaskSession([parsedDraft], "What is the SLA latency cap?", "map-pdf", "sources_only");
    expect(session.sourcePassages.every((p) => p.sourceKind === "pdf")).toBe(true);
  });

  it("ranks deep-document passages by BM25 + CJK 2-gram relevance while preserving multi-source coverage", () => {
    const paragraphs = Array.from({ length: 80 }, (_, idx) => {
      if (idx === 68) {
        return "定价模型核心结论：企业版席位费为每月 29 美元，包含私有部署与单点登录 SSO。";
      }
      if (idx === 72) {
        return "SLA Latency Benchmark: Tail p99 latency drops to 14ms after incremental layout caching.";
      }
      return `Background section ${idx + 1}: routine operational status update and general onboarding checklist.`;
    });
    const longDoc = { ...draft(paragraphs.join("\n\n"), "80-Page-Spec"), selected: [0] };
    const shortCounter = { ...draft("Competitor Note: Rival charges $49/seat without SSO.", "Competitor-Brief"), selected: [0] };

    // Bilingual query targeting deep paragraphs #69 & #73 (far beyond index 23!)
    const ranked = selectRelevantPassages([longDoc, shortCounter], "企业版席位定价与 p99 latency benchmark");
    const totalSelected = ranked.reduce((sum, s) => sum + s.selected.length, 0);
    expect(totalSelected).toBe(24);
    expect(ranked[1].selected).toEqual([0]); // Short source guaranteed at least 1 passage
    expect(ranked[0].selected).toContain(68);
    expect(ranked[0].selected).toContain(72);

    // Uploading a long source when a prompt is already typed auto-selects relevant passages
    const appended = appendNamedSourceFile([shortCounter], longDoc, "企业版席位定价 SSO");
    expect(appended[1].selected).toContain(68);
  });
});
