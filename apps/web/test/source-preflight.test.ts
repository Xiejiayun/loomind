import { MAX_OFFICE_ZIP_BYTES } from "@mindmap/core";
import { describe, expect, it, vi } from "vitest";
import { getWebMessages } from "../src/i18n.js";
import {
  buildSourceTaskSession, createNamedSource, MAX_SOURCE_CHARS, parseNamedSourceFile, selectBalancedPassages, sourcePassages,
  splitSourceText, updateNamedSourceText, type NamedSourceDraft,
} from "../src/sources/preflight.js";

const draft = (text: string, name = "Interview"): NamedSourceDraft => ({ ...createNamedSource(), name, text, selected: [0] });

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
});
