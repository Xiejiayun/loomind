import { afterEach, describe, expect, it, vi } from "vitest";
import { listCloudPage, listTrashPage, purgeTrash } from "../src/drafts/cloud.js";
import { NEXT_MAPS_HEADER, OWNER_HEADER } from "../src/drafts/shared.js";

const id = crypto.randomUUID();
const updatedAt = "2026-12-01T08:00:00.123Z";
const map = { id, updatedAt, title: "Private title", revision: 1, workspaceId: null, access: "owner" };
const trashed = { ...map, deletedAt: updatedAt };

afterEach(() => vi.unstubAllGlobals());

describe("paged cloud lists", () => {
  it("forwards opaque cursors and read bookmarks and keeps array-only responses compatible", async () => {
    const cursor = "updatedAt~id~a+b:1";
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json([map], { headers: { [NEXT_MAPS_HEADER]: cursor, "X-Loomind-DB-Bookmark": "page-1" } }))
      .mockResolvedValueOnce(Response.json([]));
    vi.stubGlobal("fetch", fetcher);
    expect(await listCloudPage("alice")).toEqual({ items: [map], nextCursor: cursor });
    expect((await listCloudPage("alice", cursor)).items).toEqual([]);
    const [path, options] = fetcher.mock.calls[1];
    expect(path).toBe(`/api/mindmaps?cursor=${encodeURIComponent(cursor)}`);
    expect(options?.headers).toMatchObject({ [OWNER_HEADER]: "alice", "X-Loomind-DB-Bookmark": "page-1" });
  });

  it("rejects malformed and non-advancing pages instead of reporting an empty list", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json([map]))
      .mockResolvedValueOnce(Response.json([trashed], { headers: { [NEXT_MAPS_HEADER]: "same" } }))
      .mockResolvedValueOnce(Response.json([{ ...map, access: "invalid" }])));
    await expect(listTrashPage("alice")).rejects.toMatchObject({ status: 502 });
    await expect(listTrashPage("alice")).rejects.toMatchObject({ status: 502 });
    await expect(listTrashPage("alice", "same")).rejects.toMatchObject({ status: 502 });
    await expect(listCloudPage("alice")).rejects.toMatchObject({ status: 502 });
  });

  it("only sends confirmed identities and rejects invalid receipts before removing local copies", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ deleted: 1, ids: [id] }))
      .mockResolvedValueOnce(Response.json({ deleted: 1 }))
      .mockResolvedValueOnce(Response.json({ deleted: 1, ids: [crypto.randomUUID()] }))
      .mockResolvedValueOnce(Response.json({ deleted: 2, ids: [id, id] }));
    vi.stubGlobal("fetch", fetcher);
    expect(await purgeTrash("alice", [trashed])).toEqual([id]);
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe("/api/mindmaps/trash");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ items: [{ id, revision: 1, deletedAt: updatedAt }] });
    for (let attempt = 0; attempt < 3; attempt++) await expect(purgeTrash("alice", [trashed])).rejects.toMatchObject({ status: 502 });
  });
});
