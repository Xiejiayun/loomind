import { useEffect, useSyncExternalStore } from "react";
import libraryUrl from "../../../packages/core/src/generated/illustrations/artwork-library.json?url";
import { fluentIds } from "../../../packages/core/src/generated/illustrations/ids.js";
import { artworkIntegrity, blockSize } from "../../../packages/core/src/generated/illustrations/metadata.js";
import type { IllustrationCatalog } from "../../../packages/core/src/theme/illustration-source.js";

type Library = { catalog: IllustrationCatalog; blocks: string[] };
type LoadState = "idle" | "loading" | "failed" | "ready";
let library: Library | undefined;
let state: LoadState = "idle";
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function update(next: LoadState) {
  state = next;
  for (const listener of listeners) listener();
}

async function load() {
  if (state === "loading" || state === "ready") return;
  const cache = state === "failed" ? "reload" : "default";
  update("loading");
  try {
    const response = await fetch(libraryUrl, { cache, integrity: artworkIntegrity, signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`Illustration library: HTTP ${response.status}`);
    const data: Library = await response.json();
    if (!data?.catalog || !Array.isArray(data.blocks) || data.blocks.length !== Math.ceil(fluentIds.length / blockSize)) {
      throw new Error("Invalid illustration library");
    }
    library = data;
  } catch {
    update("failed");
    return;
  }
  update("ready");
}

const pending = { failed: false, retry: load };
const failed = { failed: true, retry: load };

export function useIllustrationLibrary(enabled: boolean) {
  const status = useSyncExternalStore(subscribe, () => enabled ? state : "ready");
  useEffect(() => { if (enabled) void load(); }, [enabled]);
  return status === "ready" ? null : status === "failed" ? failed : pending;
}

function requireLibrary(): Library {
  if (!library) throw new Error("The illustration library has not loaded yet.");
  return library;
}

export function readIllustrationCatalog() {
  return requireLibrary().catalog;
}

export function readIllustrationBlock(index: number) {
  return requireLibrary().blocks[index];
}
