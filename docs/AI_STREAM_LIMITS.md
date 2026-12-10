# Hosted AI request limits

Hosted Pro runs a fresh gateway web search for each real AI turn, including clarification and outline review. With `PRO_WEB_SEARCH_REQUIRED=true`, the Worker allows 60 seconds for the Responses API to return a completed `web_search_call` with `action.type` set to `search`. If the gateway times out, only opens a page, or otherwise fails to confirm the search, the request ends before generation. Deployments using `PRO_WEB_SEARCH_REQUIRED=false` retain conditional Azure Bing or Tavily search with graceful degradation.

After search, Pro generation allows 60 seconds for the first non-whitespace model text and 180 seconds for the entire model request. Heartbeats, reasoning metadata, and status events do not extend the first-text deadline. Pro's Responses-to-Chat fallback shares both deadlines.

The Worker enforces these UTF-8 budgets while reading and generating output:

| Data | Limit |
| --- | --- |
| Incoming `/api/ai/stream` JSON request body (including up to 24 `sourcePassages`) | 128 KiB |
| Required web search response body | 384 KiB |
| Each upstream generation response body, including non-SSE JSON | 4 MiB |
| One SSE frame, including field names and comments | 1 MiB |
| Accumulated model text | 4 MiB |
| Pro HTTP error body | 16 KiB |
| Emitted SSE events, including repeated map previews | 16 MiB |

SSE frame size uses normalized one-byte line endings and excludes the final blank separator. A final error event can exceed the emitted-event budget by its small message size so clients receive the reason for failure. These transport limits complement the editor's node and field limits. Exceeding a limit fails with `INVALID_OUTPUT`; the Worker does not truncate structured model JSON. Deadline failures emit `UPSTREAM_TIMEOUT`.

Client disconnects and cancellation abort the upstream request and cancel the response reader. Pending reads stop locally even if the provider ignores cancellation; a late response body is cancelled. Timers and event listeners are removed when the operation ends. Request cleanup is registered with `ExecutionContext.waitUntil`, subject to Cloudflare's post-disconnect lifetime limit.

Failed, cancelled, Tier B clarification (`clarify`), and Tier C outline confirmation (`outline_draft`) turns refund their reserved Loomind allowance once, without removing earlier successful usage. A completed generation stays charged. Tavily attempts remain consumed even when model generation fails. Database refund writes remain best effort if D1 is unavailable. Cancellation limits local work and requests; it does not guarantee that a hosted provider stops inference or reverses its charges.

Validation uses controlled clocks, fixture providers, and local workerd D1. It does not call hosted models.
