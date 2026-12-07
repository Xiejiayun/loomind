const BOOKMARK_HEADER = "X-Loomind-DB-Bookmark";

let latestBookmark: string | null = null;

/**
 * Returns the latest D1 Read Replication session bookmark header for Read-Your-Writes causality
 * across regional replicas.
 */
export function dbBookmarkHeaders(): Record<string, string> {
  return latestBookmark ? { [BOOKMARK_HEADER]: latestBookmark } : {};
}

export function captureDbBookmark(response: Response): void {
  const next = response.headers.get(BOOKMARK_HEADER)?.trim();
  if (next) latestBookmark = next;
}

export function resetDbBookmark(): void {
  latestBookmark = null;
}
