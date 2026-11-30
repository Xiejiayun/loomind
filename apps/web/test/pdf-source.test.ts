import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDocument } from "pdfjs-dist";
import { readPdfSource } from "../src/pdf-source.js";
import type { SourceReadProgress } from "../src/source-read.js";

vi.mock("pdfjs-dist", () => ({ getDocument: vi.fn(), GlobalWorkerOptions: {} }));
vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({ default: "test-worker.js" }));

describe("local PDF reading", () => {
  beforeEach(() => { vi.stubGlobal("location", { origin: "https://loomind.test" }); });
  afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

  it("reads beyond 16 MiB and 100 pages without dropping text or page references", async () => {
    const quote = "Exact 😀𠮷中文 text. ".repeat(20);
    const cleanup = vi.fn();
    const getPage = vi.fn(async () => ({ getTextContent: async () => ({ items: [{ str: quote, hasEOL: true }] }), cleanup }));
    const destroy = vi.fn(async () => {});
    vi.mocked(getDocument).mockReturnValue({ promise: Promise.resolve({ numPages: 101, getPage }), destroy } as never);
    const progress: SourceReadProgress[] = [];
    const result = await readPdfSource(new File([new Uint8Array(16 * 1024 * 1024 + 1)], "large.pdf"), "en", { onProgress: (value) => progress.push(value) });
    expect(result.pages).toBe(101);
    expect(result.passages).toHaveLength(101);
    expect(result.passages.map((passage) => passage.quote)).toEqual(Array(101).fill(quote));
    expect(result.passages.map((passage) => passage.page)).toEqual(Array.from({ length: 101 }, (_, i) => i + 1));
    expect(result.emptyPages).toEqual([]);
    expect(progress.filter((value) => value.phase === "pdf").map((value) => value.completed)).toEqual(Array.from({ length: 102 }, (_, i) => i));
    expect(cleanup).toHaveBeenCalledTimes(101);
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it("destroys an in-flight PDF on abort and never starts the next page", async () => {
    let started!: () => void;
    const extracting = new Promise<void>((resolve) => { started = resolve; });
    let release!: (value: { items: [] }) => void;
    const cleanup = vi.fn();
    const getPage = vi.fn(async () => ({ getTextContent: () => { started(); return new Promise((resolve) => { release = resolve; }); }, cleanup }));
    const destroy = vi.fn(async () => {});
    vi.mocked(getDocument).mockReturnValue({ promise: Promise.resolve({ numPages: 101, getPage }), destroy } as never);
    const controller = new AbortController();
    const reading = readPdfSource(new File(["PDF"], "cancel.pdf"), "en", { signal: controller.signal });
    await extracting;
    controller.abort();
    await expect(reading).rejects.toMatchObject({ name: "AbortError" });
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(getPage).toHaveBeenCalledExactlyOnceWith(1);
    release({ items: [] });
    await Promise.resolve();
    expect(getPage).toHaveBeenCalledTimes(1);
  });

  it("does not create a PDF worker after a cancelled file read", async () => {
    const file = new File(["PDF"], "cancel.pdf");
    let release!: (value: ArrayBuffer) => void;
    vi.spyOn(file, "arrayBuffer").mockReturnValue(new Promise((resolve) => { release = resolve; }));
    const controller = new AbortController();
    const reading = readPdfSource(file, "en", { signal: controller.signal });
    controller.abort();
    await expect(reading).rejects.toMatchObject({ name: "AbortError" });
    release(new ArrayBuffer(0));
    await Promise.resolve();
    expect(getDocument).not.toHaveBeenCalled();
  });
});
