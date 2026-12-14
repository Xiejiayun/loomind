import { useCallback, useEffect, useRef, useState } from "react";
import { getLocale } from "@mindmap/core/i18n";
import { captureDbBookmark, dbBookmarkHeaders } from "./db-bookmark.js";
import { MAP_ID, OWNER_HEADER } from "./drafts/shared.js";
import { useI18n } from "./i18n.js";
import type { KnowledgeHit } from "./workspace-commandk.js";

interface Backlink {
  sourceMapId: string;
  sourceMapTitle: string;
  sourceSheetId: string;
  sourceTopicId: string;
  sourceTitle: string;
  targetTopicId: string;
}

type Entries = { results: KnowledgeHit; backlinks: Backlink };
type Coverage = {
  scope?: "recent" | "index";
  topicsPerMap?: number;
  mapsPerRequest?: number;
  maxResults?: number;
  truncated?: boolean;
  linksPerMap?: number;
};
type Page<Entry> = {
  source: string;
  entries: Entry[];
  nextCursor?: string;
  coverage?: Coverage;
  busy: boolean;
  failed: boolean;
};

export function knowledgeKey(item: KnowledgeHit | Backlink) {
  return JSON.stringify("sourceMapId" in item
    ? [item.sourceMapId, item.sourceSheetId, item.sourceTopicId, item.targetTopicId]
    : [item.mapId, item.sheetId, item.topicId]);
}

function validEntries<Field extends keyof Entries>(rows: unknown, field: Field): rows is Entries[Field][] {
  return Array.isArray(rows) && rows.every((row) => {
    if (!row || typeof row !== "object") return false;
    if (field === "backlinks") return typeof row.sourceMapId === "string" && MAP_ID.test(row.sourceMapId)
      && [row.sourceMapTitle, row.sourceSheetId, row.sourceTopicId, row.sourceTitle, row.targetTopicId].every((value) => typeof value === "string");
    return typeof row.mapId === "string" && MAP_ID.test(row.mapId)
      && [row.mapTitle, row.sheetId, row.topicId, row.title, row.snippet].every((value) => typeof value === "string");
  });
}

export function useKnowledgePages<Field extends keyof Entries>(field: Field, owner: string | undefined, path?: string) {
  const source = JSON.stringify([field, owner, path]);
  const [page, setPage] = useState<Page<Entries[Field]> | null>(null);
  const active = useRef<AbortController | null>(null);
  const load = useCallback(async (signal: AbortSignal, cursor?: string) => {
    if (!owner || !path || signal.aborted) return;
    setPage((prev) => cursor && prev ? { ...prev, busy: true, failed: false } : { source, entries: [], busy: true, failed: false });
    const query = cursor ? `${path.includes("?") ? "&" : "?"}cursor=${encodeURIComponent(cursor)}` : "";
    try {
      const response = await fetch(path + query, {
        credentials: "same-origin", cache: "no-store",
        headers: { [OWNER_HEADER]: owner, "X-Loomind-Locale": getLocale(), ...dbBookmarkHeaders() },
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      });
      if (signal.aborted) return;
      captureDbBookmark(response);
      if (!response.ok) throw new Error("Lookup failed");
      const data = await response.json() as Partial<Record<Field, unknown>> & { nextCursor?: string; coverage?: Coverage };
      if (signal.aborted) return;
      const rows = data[field];
      const nextCursor = data.nextCursor;
      if (!validEntries(rows, field) ||
        (nextCursor !== undefined && (typeof nextCursor !== "string" || !nextCursor || nextCursor === cursor))) {
        throw new Error("Invalid lookup page");
      }
      setPage((prev) => {
        const merged = new Map((cursor && prev?.source === source ? prev.entries : []).map((item) => [knowledgeKey(item), item]));
        for (const item of rows) merged.set(knowledgeKey(item), item);
        return { source, entries: Array.from(merged.values()), nextCursor, coverage: data.coverage, busy: false, failed: false };
      });
    } catch {
      if (!signal.aborted) setPage((prev) => prev && { ...prev, busy: false, failed: true });
    }
  }, [field, source, owner, path]);

  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    setPage(null);
    if (!path || !owner) return;
    const timer = window.setTimeout(() => void load(controller.signal), field === "results" ? 180 : 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [field, owner, path, load]);

  const current = page?.source === source ? page : null;
  return {
    entries: current?.entries ?? [],
    coverage: current?.coverage,
    busy: current?.busy ?? Boolean(owner && path),
    failed: current?.failed ?? false,
    hasMore: Boolean(current?.nextCursor),
    more() {
      if (active.current && current && !current.busy) void load(active.current.signal, current.nextCursor);
    },
  };
}

function isBound(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function KnowledgePager({ page, search }: { page: ReturnType<typeof useKnowledgePages>; search?: boolean }) {
  const { t } = useI18n();
  const { coverage, busy, failed, hasMore, more } = page;
  let scope = t.cmdk.indexedOnly;
  if (!search && isBound(coverage?.linksPerMap)) {
    scope = t.editorWorkspace.backlinksScope(coverage.linksPerMap);
  } else if (search && isBound(coverage?.topicsPerMap)) {
    if (coverage.scope === "recent" && isBound(coverage.mapsPerRequest)) scope = t.cmdk.recentScope(coverage.mapsPerRequest, coverage.topicsPerMap);
    if (coverage.scope === "index" && isBound(coverage.maxResults)) scope = t.cmdk.indexScope(coverage.maxResults, coverage.topicsPerMap);
  }
  return <div className="lm-knowledge-pager" aria-busy={busy}>
    <span role="status">{failed ? t.cmdk.lookupFailed : busy ? t.cmdk.lookingUp : <>
      {search && !page.entries.length && t.cmdk.knowledgeMatches(0)} {scope}
      {search && coverage?.truncated === true && !hasMore && ` ${t.cmdk.refineSearch}`}
    </>}</span>
    {(failed || hasMore) && <button type="button" className="lm-secondary-button" disabled={busy} onClick={more}>
      {failed ? t.common.retry : t.cmdk.moreResults}
    </button>}
  </div>;
}
