import { MAP_ID, NEXT_MAPS_HEADER } from "../src/drafts/shared.js";
import { HttpError, json } from "./http.js";

export const MAP_PAGE_SIZE = 500;
type SortKey = "updatedAt" | "deletedAt";

export function mapCursor(request: Request, key: SortKey): [string, string] | [] {
  const raw = new URL(request.url).searchParams.get("cursor");
  if (raw === null) return [];
  const [field, id, time, extra] = raw.split("~");
  if (field !== key || !MAP_ID.test(id) || extra !== undefined || !/^[\dT:Z.+ -]{10,40}$/.test(time) || !Number.isFinite(Date.parse(time))) {
    throw new HttpError(400, "列表游标无效，请刷新后重试。");
  }
  return [time, id];
}

export function mapPage<Key extends SortKey, Row extends { id: string } & Record<Key, string>>(
  rows: Row[], key: Key, limit: number,
) {
  const last = rows[limit - 1];
  const nextCursor = rows.length > limit ? `${key}~${last.id}~${last[key]}` : undefined;
  return { items: rows.slice(0, limit), nextCursor };
}

export function mapListResponse(items: unknown[], nextCursor?: string) {
  return json(items, 200, [], nextCursor ? { [NEXT_MAPS_HEADER]: nextCursor } : undefined);
}
