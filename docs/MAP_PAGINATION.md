# Workspace and trash pagination

## Reading lists

- `GET /api/workspace/bootstrap` still returns the first 500 visible maps along with workspaces, order and invites. A nonempty `nextMapsCursor` means the map list is partial. Fetch the next page from `GET /api/mindmaps?cursor=…`, not by repeating bootstrap.
- `GET /api/mindmaps` (500 active maps) and `GET /api/mindmaps/trash` (200 owned trash entries) retain their JSON arrays. Read the optional `X-Loomind-Next-Cursor` header, URL-encode its opaque value and send it to the same list. An absent cursor ends the traversal. Omit the cursor to refresh from the start.
- All requests use the current account and existing D1 bookmark conventions. Visibility is checked on every page. Order is descending update time (trash: deletion time), then ascending ID. A cursor does not require the previous row to still exist. An invalid or mismatched cursor returns 400.

These are live pages, not a transaction across requests. Insertions, access changes or edits may move entries before a cursor. Refresh to reconcile them. Merge by ID without discarding pending drafts or reinstating an entry removed locally during the request. Do not infer a 404, an empty workspace, or a complete count from a partial list. Resolve a deep link independently via `GET /api/mindmaps/:id/summary`.

## Permanent deletion

The new client enables **Empty trash** only after reaching the last page. It freezes the confirmed rows and sends up to 200 at a time to `POST /api/mindmaps/trash`, with a 48 KiB JSON body limit:

```json
{"items":[{"id":"0123456789abcdef0123456789abcdef","revision":3,"deletedAt":"2026-12-14T03:04:05.000Z"}]}
```

In each D1 batch, cleanup and deletion match owner, ID, deletion time and revision together. A restored, changed or newly trashed entry outside that selection is not removed. The response is `{ deleted, ids }`. Clean local caches only for validated returned IDs. A short receipt, request failure or cache failure stops subsequent batches and triggers a refresh. Check the remaining entries and confirm again; successful earlier batches are not rolled back. Navigation cancels unsent batches, not an in-flight server operation.

For older clients, the unqualified `DELETE /api/mindmaps/trash` still returns `{ deleted }` for a single server-side page and returns 409 above 200 entries. It cannot attest what an old client displayed. The new client must never fall back to this method when a previous Worker rejects POST. Reload after a rollback or version change. A Worker rollback does not restore deleted data.
