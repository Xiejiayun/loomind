# Hosted AI request limits

Hosted Pro selects web search after routing. Clarifications and outline reviews return before search. Source-only tasks, many structural edits and non-web Pitch turns also skip public search; a search can reuse a cached result. With `PRO_WEB_SEARCH_REQUIRED=true`, GPT has 60 seconds to return a completed `web_search_call` with `action.type` set to `search`. When Grok media search is configured (`PRO_CRITIC_MODEL` / `PRO_MEDIA_SEARCH_MODEL`), it runs in parallel with GPT and has its own 120-second deadline. Grok uses `web_search` with `enable_image_search: true` and adds `x_search` on deep research, critique, and diverge turns. By default (`PRO_IMAGE_SEARCH_REQUIRED` unset or `"false"`), Grok runs in **progressive enhancement** mode: the mind-map generator does not wait for Grok before starting once primary search and the bounded workspace lookup settle, while verified images from Grok are patched onto matching nodes incrementally once ready (and imagery is gracefully skipped without failing the turn if Grok times out or errors). Setting `PRO_IMAGE_SEARCH_REQUIRED=true` restores strict pre-generation blocking for Grok image search. The same 120-second limit applies when `PRO_SEARCH_*` routes primary search to Grok.

The Worker requests streaming Responses from Grok so the gateway can begin sending events while tools run. If the gateway rejects streaming with HTTP 406 or a structured HTTP 400 or 422 error identifying streaming as unsupported, the Worker retries once with a non-streaming request within the original 120-second deadline. For `text/event-stream`, the Worker verifies tool calls in the full response carried by the terminal `response.completed` event. It also accepts a non-streaming JSON response from the gateway and verifies the same tool calls. If primary required web search (or Grok when `PRO_IMAGE_SEARCH_REQUIRED=true`) times out, reports an error, only opens a page, or ends without confirming completion, the Worker cancels any outstanding search and ends the turn before generation.

After search, Pro generation allows 60 seconds for the first non-whitespace model text and 180 seconds for the entire model request. Heartbeats, reasoning metadata, and status events do not extend the first-text deadline. Pro's Responses-to-Chat fallback shares both deadlines. These are model deadlines, not an end-to-end request deadline. An optional workspace lookup can run in parallel with search and has its own 350 ms wait budget. Pitch visual enrichment can wait up to 6 seconds for pending media before the provider call. See [event and stage timing boundaries](OBSERVABILITY.md#schema-version-1).

The Worker enforces these UTF-8 budgets while reading and generating output:

| Data | Limit |
| --- | --- |
| Incoming `/api/ai/stream` JSON request body (including up to 24 `sourcePassages`) | 128 KiB |
| Search JSON response body or one search SSE frame | 384 KiB |
| Search SSE response body | 4 MiB |
| Each upstream generation response body, including non-SSE JSON | 4 MiB |
| One generation SSE frame, including field names and comments | 1 MiB |
| Accumulated model text | 4 MiB |
| Pro HTTP error body | 16 KiB |
| Emitted SSE events, including repeated map previews | 16 MiB |

SSE frame size uses normalized one-byte line endings and excludes the final blank separator. A final error event can exceed the emitted-event budget by its small message size so clients receive the reason for failure. These transport limits complement the editor's node and field limits. Exceeding a limit fails with `INVALID_OUTPUT`; the Worker does not truncate structured model JSON. Deadline failures emit `UPSTREAM_TIMEOUT`.

Client disconnects and cancellation abort the upstream request and cancel the response reader. Pending reads stop locally even if the provider ignores cancellation; a late response body is cancelled. Timers and event listeners are removed when the operation ends. Request cleanup is registered with `ExecutionContext.waitUntil`, subject to Cloudflare's post-disconnect lifetime limit.

Failed, cancelled, Tier B clarification (`clarify`), and Tier C outline confirmation (`outline_draft`) turns refund their reserved Loomind allowance once, without removing earlier successful usage. A completed generation stays charged. Database refund writes remain best effort if D1 is unavailable. Cancellation limits local work and requests; it does not guarantee that a hosted provider stops inference or reverses its charges.

Validation uses controlled clocks, fixture providers, and local workerd D1. It does not call hosted models.
