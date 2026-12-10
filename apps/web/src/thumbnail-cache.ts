export interface ThumbnailExternalImage {
  topicId: string;
  resourceId: string;
  src: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ThumbnailViewBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ThumbnailArtwork {
  blob: Blob;
  backgroundColor: string;
  backgroundImage?: string;
  viewBox?: ThumbnailViewBox;
  externalImages?: ThumbnailExternalImage[];
}

export function thumbnailKey(owner: string, mapId: string, version: readonly (string | number | boolean | undefined)[]): string {
  return JSON.stringify([owner, mapId, version]);
}

/** Retain rendered data only. Each mounted image owns and releases its own Blob URL. */
export class ThumbnailCache {
  private readonly entries = new Map<string, ThumbnailArtwork>();
  private bytes = 0;

  constructor(private readonly maxEntries = 24, private readonly maxBytes = 8 * 1024 * 1024) {}

  getOrCreate(key: string | undefined, appearance: string, render: () => ThumbnailArtwork): ThumbnailArtwork {
    const scopedKey = key === undefined ? undefined : JSON.stringify([key, appearance]);
    const cached = scopedKey === undefined ? undefined : this.entries.get(scopedKey);
    if (cached) {
      this.entries.delete(scopedKey!);
      this.entries.set(scopedKey!, cached);
      return cached;
    }
    const artwork = render();
    if (scopedKey === undefined || this.maxEntries <= 0 || artwork.blob.size > this.maxBytes) return artwork;
    while (this.entries.size >= this.maxEntries || this.bytes + artwork.blob.size > this.maxBytes) {
      const oldest = this.entries.keys().next().value!;
      this.bytes -= this.entries.get(oldest)!.blob.size;
      this.entries.delete(oldest);
    }
    this.entries.set(scopedKey, artwork);
    this.bytes += artwork.blob.size;
    return artwork;
  }
}

export const thumbnailCache = new ThumbnailCache();
