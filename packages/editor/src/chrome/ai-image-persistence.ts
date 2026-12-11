import {
  collectAllTopics,
  type ApplyCommandOptions,
  type InlineAsset,
  type MindmapCommand,
  type SyncAdapter,
} from "@loomind/core";
import { processImageFileForTopic } from "../canvas/image-utils.js";
import { isPublicHttpsSearchImageUrl } from "./ai-search-sources.js";

const MAX_DOWNLOAD_BYTES = 5 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 12_000;
const RASTER_MIMES = new Set(["image/png", "image/jpeg", "image/webp"]);

function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) { reject(signal.reason); return; }
    signal.addEventListener("abort", abort, { once: true });
    operation.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export interface AiImagePersistenceOptions {
  signal?: AbortSignal;
  proxyUrlBuilder?: (externalUrl: string) => string;
  /** Limit retries to images belonging to the selected conversation turn. */
  onlyUrls?: ReadonlySet<string>;
  commandOptions?: ApplyCommandOptions;
}

export type PreparedAiImage =
  | { ok: true; asset: InlineAsset; displayWidth: number; displayHeight: number }
  | { ok: false; error: "download" | "decode" | "cancelled" };

/** Use the host's authenticated image proxy when available; the SDK itself has no hosted route. */
export async function prepareAiImage(
  asset: InlineAsset,
  options: AiImagePersistenceOptions = {},
): Promise<PreparedAiImage> {
  const url = asset.externalUrl;
  if (!url || !isPublicHttpsSearchImageUrl(url)) return { ok: false, error: "download" };
  // AI image downloads use public DNS names, never IP literals (including URL-normalized numeric forms).
  if (/^[\d.]+$/.test(new URL(url).hostname)) return { ok: false, error: "download" };
  const timeout = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  try {
    signal.throwIfAborted();
    const response = await fetch(options.proxyUrlBuilder?.(url) ?? url, {
      signal,
      credentials: options.proxyUrlBuilder ? "same-origin" : "omit",
      redirect: "error",
    });
    const headerMime = (response.headers.get("content-type") ?? "").split(";", 1)[0].trim().toLowerCase();
    // Some image hosts use this JPEG alias; decoding and byte limits still apply.
    const mimeType = headerMime === "image/jpg" ? "image/jpeg" : headerMime;
    if (!response.ok || !RASTER_MIMES.has(mimeType) || Number(response.headers.get("content-length")) > MAX_DOWNLOAD_BYTES) {
      await response.body?.cancel();
      return { ok: false, error: "download" };
    }
    const reader = response.body?.getReader();
    if (!reader) return { ok: false, error: "download" };
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let bytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > MAX_DOWNLOAD_BYTES) {
          await reader.cancel();
          return { ok: false, error: "download" };
        }
        chunks.push(new Uint8Array(value));
      }
    } finally {
      reader.releaseLock();
    }
    if (!bytes) return { ok: false, error: "decode" };
    // Decode from downloaded bytes before storing; never persist HTML or a broken remote URL as a thumbnail.
    const processed = await abortable(processImageFileForTopic(new Blob(chunks, { type: mimeType }), mimeType), signal);
    signal.throwIfAborted();
    if (!processed.ok) return { ok: false, error: "decode" };
    return {
      ok: true,
      asset: {
        ...asset,
        mimeType: processed.mimeType,
        dataBase64: processed.dataBase64,
        sha256: processed.sha256,
        width: processed.assetWidth,
        height: processed.assetHeight,
      },
      displayWidth: processed.displayWidth,
      displayHeight: processed.displayHeight,
    };
  } catch {
    return { ok: false, error: options.signal?.aborted ? "cancelled" : "download" };
  }
}

export interface AiImagePersistenceResult {
  saved: number;
  failed: number;
  skipped: number;
  images: Array<{ imageUrl: string; sourceUrl?: string; title?: string; domain: string }>;
}

/** Upgrade URL-only AI assets in place so normal local/cloud document saves carry their bytes. */
export async function persistAiImages(
  adapter: SyncAdapter,
  sheetId: string,
  options: AiImagePersistenceOptions = {},
): Promise<AiImagePersistenceResult> {
  const result: AiImagePersistenceResult = { saved: 0, failed: 0, skipped: 0, images: [] };
  const snapshot = adapter.getDocument();
  const sheet = snapshot.sheets.find((entry) => entry.id === sheetId);
  if (!sheet) return result;
  const assets = new Map<string, { asset: InlineAsset; topicIds: string[] }>();
  for (const topic of collectAllTopics(sheet).values()) {
    const asset = topic.image && snapshot.assets[topic.image.resourceId];
    if (!asset?.externalUrl || !asset.resourceId.startsWith("img-web-") || asset.dataBase64 || !isPublicHttpsSearchImageUrl(asset.externalUrl)) continue;
    if (options.onlyUrls && !options.onlyUrls.has(asset.externalUrl)) continue;
    const entry = assets.get(asset.resourceId) ?? { asset, topicIds: [] };
    entry.topicIds.push(topic.id);
    assets.set(asset.resourceId, entry);
  }
  const pending = [...assets.values()];
  let next = 0;
  // Keep concurrent decodes and transient download buffers bounded on mobile.
  await Promise.all(Array.from({ length: Math.min(3, pending.length) }, async () => {
    while (next < pending.length) {
      const { asset, topicIds } = pending[next++];
      const prepared = await prepareAiImage(asset, options);
      const current = adapter.getDocument();
      const liveSheet = current.sheets.find((entry) => entry.id === sheetId);
      const liveTopics = liveSheet && collectAllTopics(liveSheet);
      const liveAsset = current.assets[asset.resourceId];
      // Downloads may finish after a user deletes/replaces a node or its image. Never resurrect it.
      const targets = topicIds.flatMap((id) => {
        const topic = liveTopics?.get(id);
        return topic?.image?.resourceId === asset.resourceId ? [topic] : [];
      });
      if (!targets.length || liveAsset?.externalUrl !== asset.externalUrl || liveAsset.dataBase64 || options.signal?.aborted) {
        result.skipped++;
        continue;
      }
      result.images.push({
        imageUrl: asset.externalUrl!,
        ...(asset.sourceUrl ? { sourceUrl: asset.sourceUrl } : {}),
        ...(asset.alt ? { title: asset.alt } : {}),
        domain: new URL(asset.externalUrl!).hostname,
      });
      if (!prepared.ok) {
        result.failed++;
        continue;
      }
      const commands: MindmapCommand[] = targets.map((topic) => ({
        type: "topic/setImage", sheetId, topicId: topic.id,
        image: topic.image!, asset: { ...prepared.asset, sourceUrl: liveAsset.sourceUrl, alt: liveAsset.alt },
      }));
      const rejected = adapter.applyCommand({ type: "batch", commands }, options.commandOptions);
      if (rejected) result.failed++;
      else result.saved++;
    }
  }));
  return result;
}
