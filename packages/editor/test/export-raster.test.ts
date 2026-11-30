import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MindmapDocument, MindmapLayoutResult } from "@loomind/core";
import { downloadBlob, exportToPngFile } from "../src/canvas/export-raster.js";

vi.mock("@loomind/core", () => ({ serializeToSvg: () => '<svg width="120" height="80" />' }));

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
});
