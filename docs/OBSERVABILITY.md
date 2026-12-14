# API and AI measurements

The Worker writes explicit, ordered data points to the `METRICS` Analytics Engine binding (`loomind_metrics`). Workers Logs, invocation logs and traces are explicitly disabled in `apps/web/wrangler.jsonc`: request URLs can contain invitation credentials, so the application does not use automatically enriched log records for these measurements. The data points contain fixed route templates, enumerated outcomes and numeric measurements; they do not contain raw URLs, query strings, headers, IP addresses, account/map IDs, prompts, documents, model text or error messages.

The target Cloudflare account must have Analytics Engine enabled before deploying this binding; follow the one-time account setup in the [deployment runbook](DEPLOYMENT.md#cloudflare-账号一次性配置). Account enablement is separate from dataset creation.

Once the account is enabled and the Worker is deployed, Cloudflare [creates the dataset on the first write](https://developers.cloudflare.com/analytics/analytics-engine/get-started/); no separate create command is required. `writeDataPoint()` returns immediately and the runtime owns the background write, so it is neither awaited nor wrapped in `waitUntil`. A missing binding or synchronous write failure is ignored without logging the raw error. Delivery is best effort, not an audit trail or billing ledger. The application makes at most one write attempt for each API response and one for each started AI generation; Analytics Engine ingestion is not an exactly-once guarantee.

The binding has `remote: false` for local development. Local validation must not enable remote Analytics Engine writes. Named Wrangler environments must declare their own dataset binding because bindings are not inherited. Production changes use the existing [deployment workflow](DEPLOYMENT.md). Local tests and deployment dry runs do not verify account enablement. Deployment error `10089` (`You need to enable Analytics Engine`) requires the account setup above; best-effort runtime writes do not bypass deployment-time binding checks.

## Sampling and correlation

Each request makes one random decision with inclusion probability 0.1. That decision governs its normal API and completed AI records (application interval `10`). HTTP 5xx API responses and **every non-completed AI outcome** bypass application sampling (interval `1`), even when the matching record of the other event type is not retained. An API 200 and a timed-out AI stream can therefore have different weights. Authentication/validation failures can have an API record without an AI record. New invite preview/accept calls send credentials via URL fragments (`/invite#<token>`) and `Authorization: Bearer` headers (`/api/invites/preview`, `/api/invites/accept`) instead of URL paths; legacy `/api/invites/:token` remains supported temporarily for previously issued links.

Analytics Engine can additionally sample at ingestion and query time; its `_sample_interval` describes that sampling, not the application's 10% decision. Correct counts and aggregates must account for both. The sampling index is `event:route:outcome`, using fixed values of at most 96 UTF-8 bytes. It groups comparable outcomes rather than assigning a unique index to every request.

The server generates a fresh request UUID, returns it as `X-Request-Id`, and uses it in AI `meta.requestId` and both metric records. Incoming request IDs are ignored. UUID correlation is opportunistic: application and Analytics Engine sampling, write failures and retention can prevent either record from being found. Do not promise reconstruction of an individual request or a complete sequence of events.

## Schema version 1

Analytics Engine supplies `timestamp` and `_sample_interval`. Column numbers are one-based; do not reorder or repurpose them. Unused string dimensions are empty. Missing, invalid or inapplicable numeric **measurements in a written block** use `-1`. Exclude this sentinel before aggregating. Older events and events that end before a stage is recorded can omit whole optional blocks. Require `blob13 = 'stages_v2'` before interpreting stage values: a missing block is not a measured zero. Core columns and their queries remain compatible.

| Column | Meaning |
| --- | --- |
| `index1` | `event:route:outcome`, for example `api_request:/api/mindmaps/:id:ok` |
| `blob1` | Schema version, currently `1` |
| `blob2` | Event: `api_request` or `ai_generation` |
| `blob3` | Fixed route template, or `unmatched` |
| `blob4` | Method: `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS`, or `OTHER` |
| `blob5` | API outcome: `ok`, `rejected` (4xx), `server_error` (5xx); AI outcome: `completed`, `cancelled`, `timeout`, `invalid_output`, `upstream_error` |
| `blob6` | Server-generated request UUID |
| `blob7` | AI tier: `pro` (`free` in historical records); empty for API records |
| `blob8` | AI provider family: `pro` or `mock` (`workers_ai` in historical records); empty for API records |
| `blob9` *(optional, `ai_generation` only)* | Zero-PII enumerated intent archetype (`decision_compare`, `execution_plan`, `root_cause`, `system_breakdown`, `knowledge_study`, `brainstorm_strategy`, `meeting_sop`, `org_hierarchy`, `source_synthesis`) or empty string |
| `blob10` *(optional, `ai_generation` only)* | Zero-PII intent route tier: `A`, `B`, or `C` (or empty string for non-`generate_map` intents) |
| `blob11` *(optional, `ai_generation` only)* | Zero-PII grounding outcome: `none`, `web_search`, `degraded`, or `user_sources` |
| `blob12` | Allowlisted AI intent (for example `generate_map`, `chat`, `deepDive`, `pitch_synthesize`); empty for unrecognized or missing intents |
| `blob13` | `stages_v2` when the new AI stage block is present. Unmarked historical records may have only some stage columns, and their search time may include the parallel knowledge wait |
| `double1` | Duration in milliseconds, with the event-specific boundaries below |
| `double2` | HTTP response status for API records; `-1` for AI records |
| `double3` | Validated document JSON UTF-8 bytes, when packing a save reached that stage; otherwise `-1` |
| `double4` | Known returned revision from a successful save, live read, or numeric response ETag; otherwise `-1` |
| `double5` | AI first substantive model-text time in milliseconds; `-1` if none arrived or for API records |
| `double6` | Accepted decoded model-text UTF-8 bytes for AI records; `-1` for API records |
| `double7` | Application interval: `1` for API 5xx or AI non-completion, `10` otherwise. Use the stored value, not an interval inferred from status |
| `double8` | AI intent routing time in ms; `-1` if no route measured |
| `double9` | Gateway search time in ms until it settles, excluding extra wait for the parallel workspace lookup |
| `double10` | Background media search time in ms if reported before the AI outcome |
| `double11` | Cache hits, additive bit mask: `1` web, `2` media |
| `double12` | Reported cost drivers, additive bit mask: `1` router model, `2` web search, `4` media search (including pending), `8` image matcher model, `16` deterministic match skipped the model |
| `double13` | Optional workspace knowledge lookup wait in ms until results, error, cancellation or the 350 ms wait budget; not the underlying database execution time |
| `double14` | Pro provider call in ms, including processing and any media work awaited inside it; not recorded for mock or routing-only turns |

Stage timings overlap; never sum them to infer total latency. A clear bit means no positive signal was recorded, not that a provider was never contacted or billed. Mask `0` and a measured `0` ms are valid. Late media cannot rewrite a finished event.

The schema does not expose token usage. Zero AI output bytes means no decoded text was accepted before termination, not that an upstream generated or billed zero tokens. An oversized chunk rejected by the input/text budget is excluded from accepted bytes. SSE framing, heartbeats, error bodies and repeated map previews are excluded. Split surrogate pairs are counted as the UTF-8 bytes of joined model text. Mock mode counts its emitted message deltas rather than a provider JSON response; compare mock and real providers separately.

`api_request.duration_ms` runs from entry into the API handler through response creation. It includes authorization, request parsing and awaited storage work. For streaming responses it stops when the response is returned, not when the body finishes; an HTTP 200 does not establish AI success. `ai_generation.duration_ms` starts after quota reservation, before Pro search and provider setup, and ends after generation and any refund cleanup. It excludes request validation and quota reservation. `first_text_ms` uses that same start and the first accepted non-whitespace decoded model text, including structured JSON characters; it measures neither the first network byte nor the first browser-rendered answer. It therefore includes Pro search time and differs from the model-only deadlines in [AI_STREAM_LIMITS.md](AI_STREAM_LIMITS.md).

## Weighted SQL examples

Use the [SQL API](https://developers.cloudflare.com/analytics/analytics-engine/sql-api/) with an account token authorized for Analytics read access. Keep the token in the operator's credential store. These examples use the stored application interval for counts and the documented [weighted aggregate functions](https://developers.cloudflare.com/analytics/analytics-engine/sql-reference/aggregate-functions/).

API request estimates by route and outcome over the last day:

```sql
SELECT blob3 AS route, blob5 AS outcome, double7 AS app_interval,
       count() AS retained_sample_rows,
       sum(_sample_interval) AS engine_weighted_points,
       sum(_sample_interval * double7) AS estimated_requests,
       sum(double1 * _sample_interval * double7)
         / sum(_sample_interval * double7) AS mean_response_ms,
       quantileExactWeighted(0.95)(double1, _sample_interval) AS p95_response_ms
FROM loomind_metrics
WHERE timestamp >= NOW() - INTERVAL '1' DAY
  AND blob1 = '1' AND blob2 = 'api_request' AND double7 IN (1, 10)
GROUP BY route, outcome, double7
ORDER BY estimated_requests DESC
```

`sum(_sample_interval)` estimates points submitted after application sampling. Multiply each row's weight by `double7` to estimate the original requests. Within a group of constant application interval, that factor cancels from a weighted percentile. For a combined mean or failure rate across intervals, divide the sums of the weighted numerator and denominator, never an average of the group means or rates. Do not multiply, average or add p95 values.

AI first-text latency, excluding generations with no accepted text:

```sql
SELECT blob7 AS tier, blob8 AS provider, blob5 AS outcome, double7 AS app_interval,
       count() AS retained_sample_rows,
       sum(_sample_interval * double7) AS estimated_generations_with_text,
       quantileExactWeighted(0.95)(double5, _sample_interval) AS p95_first_text_ms
FROM loomind_metrics
WHERE timestamp >= NOW() - INTERVAL '1' DAY
  AND blob1 = '1' AND blob2 = 'ai_generation'
  AND double5 >= 0 AND double7 IN (1, 10)
GROUP BY tier, provider, outcome, double7
```

For the outcome denominator, include generations that never produced accepted text. The two estimates below deliberately have different populations:

```sql
SELECT blob5 AS outcome, count() AS retained_sample_rows,
       sum(_sample_interval * double7) AS estimated_generations,
       sumIf(_sample_interval * double7, double5 >= 0) AS estimated_with_text
FROM loomind_metrics
WHERE timestamp >= NOW() - INTERVAL '1' DAY
  AND blob1 = '1' AND blob2 = 'ai_generation' AND double7 IN (1, 10)
GROUP BY outcome
```

For a stage-specific latency distribution use the first-text query with `blob13 = 'stages_v2'` and replace **both** references to `double5` with the same timing column, e.g. `double9` for search. Always show retained sample counts alongside estimates. Sparse subgroups cannot support reliable tail-latency or failure-rate conclusions.

## Operations and validation limits

Check current [retention and limits](https://developers.cloudflare.com/analytics/analytics-engine/limits/) and [pricing](https://developers.cloudflare.com/analytics/analytics-engine/pricing/) before enabling a new environment or changing sampling. At the documentation check on 2026-11-30, retention was three months. Pricing, included quotas and billing rollout can change; this integration makes no permanent free-service guarantee. Record the deployed commit, time window, sample counts and schema version with operational comparisons.

Tests capture the exact `writeDataPoint` arguments and exercise real local D1 save, completion, failure, timeout and cancellation paths. They verify stream/cookie preservation, per-request sampling, optional-field sentinels, and that a throwing binding does not break user operations. These checks establish application payload/control-flow behavior. They do not establish production ingestion, provider retention, platform-wide privacy properties or deployed query accuracy. No production Analytics Engine points are written during these tests. After an authorized deployment, verify the dataset schema and weighted queries against sampled real traffic through the normal operational process.

For repeatable local editor stage measurements, see [PERFORMANCE.md](PERFORMANCE.md).
