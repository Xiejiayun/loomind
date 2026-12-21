import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import {
  attemptChunkReload,
  importWithChunkRecovery,
  installChunkRecoveryListener,
  isStaleChunkError,
} from "../src/chunk-recovery.js";

function createMemoryStorage(): Pick<Storage, "getItem" | "setItem"> & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

describe("stale chunk / dynamic import recovery", () => {
  it("recognizes browser dynamic-import and Vite preload errors", () => {
    expect(
      isStaleChunkError(
        new TypeError("Failed to fetch dynamically imported module: https://loomind.jeremyxie.com/assets/PitchOverlay-DMoLG1Er.js"),
      ),
    ).toBe(true);
    expect(isStaleChunkError(new Error("error loading dynamically imported module"))).toBe(true);
    expect(isStaleChunkError(new Error("Importing a module script failed."))).toBe(true);
    expect(isStaleChunkError(new Error("Unable to preload CSS for /assets/PitchOverlay-abc.css"))).toBe(true);
    expect(isStaleChunkError(Object.assign(new Error("boom"), { name: "ChunkLoadError" }))).toBe(true);

    expect(isStaleChunkError(new Error("Cannot read properties of undefined"))).toBe(false);
    expect(isStaleChunkError(null)).toBe(false);
  });

  it("reloads once and enforces cooldown to prevent infinite reload loops", () => {
    const storage = createMemoryStorage();
    const reload = vi.fn();
    let now = 1_000_000;

    expect(attemptChunkReload({ now: () => now, storage, reload })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);

    // Within 15s cooldown -> suppressed
    now += 5_000;
    expect(attemptChunkReload({ now: () => now, storage, reload })).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);

    // After cooldown expires -> allowed again
    now += 11_000;
    expect(attemptChunkReload({ now: () => now, storage, reload })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("preserves the offline page and keeps recovery available after reconnecting", async () => {
    const network = { onLine: false };
    const target = new EventTarget();
    const storage = createMemoryStorage();
    const reload = vi.fn();
    const deps = { storage, reload, now: () => 10_000 };
    const error = new TypeError("Failed to fetch dynamically imported module");
    const cleanup = installChunkRecoveryListener(target, deps);
    vi.stubGlobal("navigator", network);
    try {
      const failed = Object.assign(new Event("vite:preloadError", { cancelable: true }), { payload: error });
      target.dispatchEvent(failed);
      expect(failed.defaultPrevented).toBe(false);
      expect(reload).not.toHaveBeenCalled();
      await expect(importWithChunkRecovery(() => Promise.reject(error), deps)).rejects.toBe(error);
      expect(storage.data.size).toBe(0);

      network.onLine = true;
      target.dispatchEvent(failed);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(attemptChunkReload(deps)).toBe(false);
    } finally {
      cleanup();
      vi.unstubAllGlobals();
    }
  });

  it("does not spend the recovery attempt on imports canceled by navigation", async () => {
    const target = new EventTarget();
    const storage = createMemoryStorage();
    const reload = vi.fn();
    const deps = { storage, reload };
    const error = new TypeError("Importing a module script failed.");
    const cleanup = installChunkRecoveryListener(target, deps);
    try {
      const leaving = new Event("beforeunload", { cancelable: true });
      target.dispatchEvent(leaving);
      expect(leaving.defaultPrevented).toBe(false);
      target.dispatchEvent(Object.assign(new Event("vite:preloadError"), { payload: error }));
      expect(reload).not.toHaveBeenCalled();
      await expect(importWithChunkRecovery(() => Promise.reject(error), deps)).rejects.toBe(error);
      expect(storage.data.size).toBe(0);

      target.dispatchEvent(new Event("pageshow"));
      expect(attemptChunkReload(deps)).toBe(true);
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      cleanup();
    }
  });

  it("allows recovery again when the browser stays on the page after beforeunload", () => {
    const target = new EventTarget();
    let now = 10_000;
    const deps = { storage: createMemoryStorage(), reload: vi.fn(), now: () => now };
    const cleanup = installChunkRecoveryListener(target, deps);
    try {
      target.dispatchEvent(new Event("beforeunload"));
      expect(attemptChunkReload(deps)).toBe(false);
      now += 2_000;
      expect(attemptChunkReload(deps)).toBe(true);
    } finally {
      cleanup();
    }
  });

  it("refuses automatic reload when sessionStorage is unavailable or throws", () => {
    const reload = vi.fn();
    expect(attemptChunkReload({ storage: null, reload })).toBe(false);
    expect(
      attemptChunkReload({
        storage: {
          getItem: () => {
            throw new Error("SecurityError");
          },
          setItem: () => {
            throw new Error("SecurityError");
          },
        },
        reload,
      }),
    ).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it("listens for vite:preloadError without calling preventDefault so errors stay authentic", () => {
    const target = new EventTarget();
    const storage = createMemoryStorage();
    const reload = vi.fn();
    let now = 5_000_000;

    const cleanup = installChunkRecoveryListener(target, { now: () => now, storage, reload });
    try {
      // Non-chunk payload should be ignored
      const unrelated = Object.assign(new Event("vite:preloadError", { cancelable: true }), {
        payload: new Error("syntax bug"),
      });
      target.dispatchEvent(unrelated);
      expect(reload).not.toHaveBeenCalled();
      expect(unrelated.defaultPrevented).toBe(false);

      // Chunk load payload triggers guarded reload, without setting defaultPrevented
      const chunkErr = Object.assign(new Event("vite:preloadError", { cancelable: true }), {
        payload: new TypeError(
          "Failed to fetch dynamically imported module: https://loomind.jeremyxie.com/assets/PitchOverlay-DMoLG1Er.js",
        ),
      });
      target.dispatchEvent(chunkErr);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(chunkErr.defaultPrevented).toBe(false);

      // Immediate second preloadError within cooldown does not reload again
      now += 1_000;
      const chunkErr2 = Object.assign(new Event("vite:preloadError", { cancelable: true }), {
        payload: new TypeError("Failed to fetch dynamically imported module"),
      });
      target.dispatchEvent(chunkErr2);
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      cleanup();
    }
  });

  it("importWithChunkRecovery rethrows when reload is suppressed or error is unrelated", async () => {
    const storage = createMemoryStorage();
    const reload = vi.fn();

    // Non-chunk error always rethrows without reloading
    await expect(
      importWithChunkRecovery(() => Promise.reject(new Error("runtime failure")), { storage, reload }),
    ).rejects.toThrow("runtime failure");
    expect(reload).not.toHaveBeenCalled();

    // First chunk error triggers reload and keeps promise pending
    let settled = false;
    const pending = importWithChunkRecovery(
      () => Promise.reject(new TypeError("Failed to fetch dynamically imported module")),
      { now: () => 10_000, storage, reload },
    ).then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await new Promise((r) => setTimeout(r, 10));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);
    void pending;

    // Second chunk error within cooldown rethrows so ErrorBoundary renders fallback UI
    await expect(
      importWithChunkRecovery(
        () => Promise.reject(new TypeError("Failed to fetch dynamically imported module")),
        { now: () => 12_000, storage, reload },
      ),
    ).rejects.toThrow("Failed to fetch dynamically imported module");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("serves HTML routes with Cache-Control: no-cache while keeping hashed assets immutable", async () => {
    const headersText = await readFile(new URL("../public/_headers", import.meta.url), "utf8");
    expect(headersText).toContain("Cache-Control: no-cache");
    expect(headersText).toContain("Cache-Control: public, max-age=31536000, immutable");
  });
});
