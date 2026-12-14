# Knowledge search and backlinks

The command palette searches indexed topics, not all text in every document. The index contains up to 500 topics and 200 outgoing cross-map links per source map. Indexing is asynchronous. A missing hit is not proof a topic or a map does not exist. [Map listing and direct links](MAP_PAGINATION.md) use separate APIs.

## Search

`GET /api/knowledge/search?q=…&limit=8` keeps the `results` array. For a nonempty query the response also describes `coverage` and may return a `nextCursor`. The server trims the query to 160 UTF-16 code units; the default page size is 20, clamped to 1–50.

- `scope: "recent"`: short terms such as `测试` are matched literally with a bounded LIKE query. One request selects up to 60 visible maps plus one lookahead map, then checks matches and visibility for at most those first 60 maps. `mapsPerRequest` and `topicsPerMap` report the limits. An **empty page can have a continuation**. Traverse by descending map update time, ascending map ID, sheet and topic; matches are relevance-sorted within the returned page. A recognized FTS error can also use this path (`reason: "fallback"`). Other database errors are not reported as zero matches.
- `scope: "index"`: queries with a term of three or more Unicode characters use trigram FTS. The top 50 candidates are ranked by BM25, then map recency and index row ID. A mixed query re-ranks that fixed window for short terms before paging. The 51st row only signals `truncated: true`; narrow the query to reach matches outside `maxResults`. A successful FTS lookup never triggers a LIKE scan, even with zero hits.

AI and Agent lookups retain their bounded single-request array interface. They do not auto-page or scan the entire workspace.

## Backlinks

`GET /api/mindmaps/:id/backlinks` keeps the `backlinks` array. Each response includes at most 100 links from visible sources, `coverage.linksPerMap` and an optional `nextCursor`. Links from one source topic to different target topics are distinct. Ties use source map, sheet, source topic and target topic after descending source update time.

## Continuing or retrying

URL-encode the opaque cursor and send it as `cursor` on the same endpoint with the same query or target map. Each request uses the current account, permissions and database bookmark. Invalid or mismatched cursors return 400; start over rather than reusing a cursor after a query or target change. For transient failures retry the same page, preserving previously received results. Older servers may return only the array field; do not infer full coverage.

Pages are live, not a cross-request snapshot. Edits, membership changes or asynchronous index updates can move entries between requests. Merge by the full result key; refresh from the start to reconcile. A new search, account or map invalidates in-flight pages. No database migration or wider indexing budget is required.
