import { describe, expect, it, vi } from "vitest";
import { ThumbnailCache, thumbnailKey } from "../src/thumbnail-cache.js";

const artwork = (text: string) => ({ blob: new Blob([text]), backgroundColor: "#fff" });

describe("thumbnail render cache", () => {
  it("reuses a rendered revision across remounts but separates accounts, maps, revisions and appearances", () => {
    const cache = new ThumbnailCache();
    const render = vi.fn(() => artwork("SVG"));
    const key = thumbnailKey("alice", "map", ["synced", 1]);
    const first = cache.getOrCreate(key, "dark", render);
    expect(cache.getOrCreate(key, "dark", render)).toBe(first);
    expect(render).toHaveBeenCalledTimes(1);
    for (const [owner, map, revision, appearance] of [
      ["bob", "map", 1, "dark"], ["alice", "other", 1, "dark"],
      ["alice", "map", 2, "dark"], ["alice", "map", 1, "light"],
    ] as const) {
      expect(cache.getOrCreate(thumbnailKey(owner, map, ["synced", revision]), appearance, render)).not.toBe(first);
    }
    expect(render).toHaveBeenCalledTimes(5);
    expect(cache.getOrCreate(key, "dark", render)).toBe(first);
  });

  it("invalidates a draft when its writer, generation, fingerprint or recovery mode changes", () => {
    const cache = new ThumbnailCache();
    const render = vi.fn(() => artwork("draft SVG"));
    const versions = [
      ["local", "writer-a", "1:abc", false], ["local", "writer-b", "1:abc", false],
      ["local", "writer-a", "2:abc", false], ["local", "writer-a", "1:def", false],
      ["local", "writer-a", "1:abc", true],
    ];
    const previews = versions.map((version) => cache.getOrCreate(thumbnailKey("alice", "map", version), "dark", render));
    expect(new Set(previews).size).toBe(5);
    expect(cache.getOrCreate(thumbnailKey("alice", "map", versions[0]), "dark", render)).toBe(previews[0]);
    expect(render).toHaveBeenCalledTimes(5);
  });

  it("evicts least recently used entries and respects the retained Blob byte budget", () => {
    const cache = new ThumbnailCache(2, 8);
    const render = vi.fn(() => artwork("1234"));
    const a = cache.getOrCreate("a", "dark", render);
    cache.getOrCreate("b", "dark", render);
    expect(cache.getOrCreate("a", "dark", render)).toBe(a);
    cache.getOrCreate("c", "dark", render);
    expect(cache.getOrCreate("a", "dark", render)).toBe(a);
    cache.getOrCreate("b", "dark", render);
    expect(render).toHaveBeenCalledTimes(4);

    const byteBound = new ThumbnailCache(24, 7);
    const first = byteBound.getOrCreate("a", "dark", render);
    byteBound.getOrCreate("b", "dark", render);
    expect(byteBound.getOrCreate("a", "dark", render)).not.toBe(first);
    const large = vi.fn(() => artwork("12345678"));
    byteBound.getOrCreate("large", "dark", large);
    byteBound.getOrCreate("large", "dark", large);
    expect(large).toHaveBeenCalledTimes(2);
  });

  it("does not retain failures or documents without a stable version key", () => {
    const cache = new ThumbnailCache();
    const render = vi.fn(() => artwork("SVG"));
    cache.getOrCreate(undefined, "dark", render);
    cache.getOrCreate(undefined, "dark", render);
    expect(render).toHaveBeenCalledTimes(2);
    expect(() => cache.getOrCreate("retry", "dark", () => { throw new Error("render failed"); })).toThrow("render failed");
    expect(cache.getOrCreate("retry", "dark", render).blob.size).toBe(3);
  });

  it("preserves external image overlay metadata alongside cached SVG blobs", () => {
    const cache = new ThumbnailCache();
    const render = vi.fn(() => ({
      blob: new Blob(["SVG"]),
      backgroundColor: "#fff",
      viewBox: { x: -100, y: -50, width: 400, height: 200 },
      externalImages: [{
        topicId: "root",
        resourceId: "img-web",
        src: "https://images.example.com/photo.jpg",
        x: -20,
        y: -10,
        width: 120,
        height: 80,
      }],
    }));
    const key = thumbnailKey("alice", "map-img", ["synced", 1]);
    const first = cache.getOrCreate(key, "light", render);
    const second = cache.getOrCreate(key, "light", render);
    expect(second).toBe(first);
    expect(second.externalImages).toHaveLength(1);
    expect(second.viewBox).toEqual({ x: -100, y: -50, width: 400, height: 200 });
    expect(render).toHaveBeenCalledTimes(1);
  });
});
