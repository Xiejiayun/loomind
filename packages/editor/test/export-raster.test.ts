import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MindmapDocument, MindmapLayoutResult } from "@loomind/core";
import { downloadBlob, exportToPngFile, exportToVectorPdf, PngExportLimitError } from "../src/canvas/export-raster.js";

const serializeToSvgMock = vi.fn((..._args: unknown[]) => '<svg width="120" height="80" />');
vi.mock("@loomind/core", () => ({ serializeToSvg: (...args: unknown[]) => serializeToSvgMock(...args) }));
vi.mock("jspdf", () => ({
  jsPDF: class {
    save = vi.fn();
  },
}));
vi.mock("svg2pdf.js", () => ({ svg2pdf: vi.fn(async () => {}) }));
vi.mock("../src/canvas/pdf-fonts.js", () => ({ preparePdfFonts: vi.fn(async () => {}) }));

describe("PNG failure cleanup", () => {
  const doc = {} as MindmapDocument;
  const layout = {} as MindmapLayoutResult;
  let failImage: boolean;
  let dimensions: Record<string, string>;
  let canvas: { width: number; height: number; getContext: ReturnType<typeof vi.fn>; toBlob: ReturnType<typeof vi.fn> };
  let context: { scale: ReturnType<typeof vi.fn>; drawImage: ReturnType<typeof vi.fn> };
  let click: ReturnType<typeof vi.fn>;
  let revoke: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    failImage = false;
    dimensions = { width: "120", height: "80" };
    context = { scale: vi.fn(), drawImage: vi.fn() };
    canvas = { width: 0, height: 0, getContext: vi.fn(() => context), toBlob: vi.fn((callback: BlobCallback) => callback(null)) };
    click = vi.fn();
    vi.stubGlobal("DOMParser", class {
      parseFromString() { return { documentElement: { getAttribute: (name: string) => dimensions[name] } }; }
    });
    vi.stubGlobal("Image", class {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) { queueMicrotask(() => failImage ? this.onerror?.() : this.onload?.()); }
    });
    vi.stubGlobal("document", { createElement: (name: string) => name === "canvas" ? canvas : { click } });
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:export-test");
    revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it.each(["image", "context", "draw", "encode"])("rejects a failed %s step and releases its resources", async (step) => {
    if (step === "image") failImage = true;
    if (step === "context") canvas.getContext.mockReturnValue(null);
    if (step === "draw") context.drawImage.mockImplementation(() => { throw new Error("Canvas draw failed"); });
    await expect(exportToPngFile(doc, layout)).rejects.toThrow();
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:export-test");
    expect([canvas.width, canvas.height]).toEqual([0, 0]);
    expect(click).not.toHaveBeenCalled();
  });

  it.each(["0", "-1", "NaN", "Infinity"])("rejects invalid dimensions %s before allocating a blob URL", async (width) => {
    dimensions.width = width;
    await expect(exportToPngFile(doc, layout)).rejects.toThrow("invalid dimensions");
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it("releases a download URL even if dispatching the download throws", () => {
    vi.useFakeTimers();
    click.mockImplementation(() => { throw new Error("Download failed"); });
    expect(() => downloadBlob(new Blob(["content"]), "test.txt")).toThrow("Download failed");
    vi.runAllTimers();
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:export-test");
  });

  it.each([[4097, 4096], [16385, 1]])("rejects %i × %i before allocating an image URL or canvas buffer", async (width, height) => {
    dimensions = { width: String(width), height: String(height) };
    await expect(exportToPngFile(doc, layout, { scale: 1 })).rejects.toBeInstanceOf(PngExportLimitError);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(canvas.getContext).not.toHaveBeenCalled();
  });

  it("accepts the exact pixel budget and a lower-scale retry", async () => {
    vi.useFakeTimers();
    canvas.toBlob.mockImplementation((callback: BlobCallback) => callback(new Blob(["PNG"], { type: "image/png" })));
    dimensions = { width: "4096", height: "4096" };
    await expect(exportToPngFile(doc, layout, { scale: 2 })).rejects.toBeInstanceOf(PngExportLimitError);
    await expect(exportToPngFile(doc, layout, { scale: 1 })).resolves.toBeUndefined();
    expect(click).toHaveBeenCalledTimes(1);
    vi.runAllTimers();
  });

  it("embeds inline images when serializing SVG for vector PDF export", async () => {
    serializeToSvgMock.mockClear();
    await exportToVectorPdf(doc, layout, "with-images.pdf");
    expect(serializeToSvgMock).toHaveBeenCalledWith(doc, {
      layout,
      transparentBg: false,
      embedImages: true,
    });
  });

  it("omits external-only image elements when serializing SVG for PNG export", async () => {
    vi.useFakeTimers();
    serializeToSvgMock.mockClear();
    canvas.toBlob.mockImplementation((callback: BlobCallback) => callback(new Blob(["PNG"], { type: "image/png" })));
    await exportToPngFile(doc, layout, { scale: 1, transparentBg: true });
    expect(serializeToSvgMock).toHaveBeenCalledWith(doc, {
      layout,
      transparentBg: true,
      embedImages: true,
      externalImages: "omit",
    });
    vi.runAllTimers();
  });
});
