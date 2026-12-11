# Editor performance measurements

Run `pnpm benchmark:editor` from the repository root after a frozen dependency install. The dedicated Vitest configuration includes only `scripts/editor.perf.ts`, so old validation copies in `.tmp` are never benchmarked. Ordinary correctness tests do not run this benchmark.

The output is one `editor_performance` JSON record with Node version, operating system, CPU, source SHA, dirty-working-tree flag, five warmups and 21 timed samples per stage. Each stage reports p50 and p95 in milliseconds. Keep the complete record with its commit when comparing changes; use the same machine and Node version, close unrelated builds and browser tests, and run several times. There is no narrow wall-clock CI threshold.

Both fixtures use built-in structures and a fixed hierarchy: one root, 100 or 300 branches, and nine leaves per branch (1,001 or 3,001 topics). The metadata reuse result therefore describes the built-in layout path, not custom plugins. Stages are measured separately:

| Stage | Included work |
| --- | --- |
| `command_rename` | Real Loro single-leaf title command, including adapter updates |
| `layout_prepare` | Full sheet preparation with an already warm text-measurement cache |
| `layout_place` | Geometry, routing and spatial-index construction from a prepared sheet |
| `metadata_layout` | Reuse decision for an existing note-body edit with structural sharing |
| `canonical_json` | Isolated full-document canonical serialization |
| `snapshot_export` | Full Loro binary snapshot export |
| `local_snapshot_cached` | Version comparison and a caller-owned copy of the cached snapshot |

These are headless measurements. They exclude browser text measurement, React commits, image decoding, IndexedDB and network I/O, and do not establish a device-independent interaction target. Use browser performance traces for those boundaries before proposing local layout, worker offloading or storage schema changes.

The `canonical_json` stage measures the serialization utility on its own. It does not imply that the editor still performs a full canonical JSON comparison during initial synchronization; that comparison has already been removed from main. Persistence and conflict reconciliation can still use canonical JSON, so their end-to-end cost needs separate measurement.

## Current reuse contracts

The editor keeps prepared geometry across sheet-title, existing note-body and existing link-target changes only while every registered structure's `layoutChildren` function is the original built-in function. A custom plugin can read the full topic and sheet, including those metadata fields. When preparation detects a custom registered function or a direct replacement of an exposed plugin's function, it bypasses reuse and clears its previous cache. After all built-in functions are restored, preparation establishes a fresh cache before subsequent reuse.

Unrelated sheets/assets and deletion ledgers do not affect geometry on this built-in path. Title, structure, style, task, badge presence, offsets, decorations, appearance and drill-root changes invalidate it. Changes to the resolved palette or skeleton definitions also invalidate it, even when their IDs remain the same. The cache lives at the immutable editor-store boundary; the public `LayoutEngine` still accepts mutable documents. Topic content always comes from the current document.

`LiveDraft` retains one internal binary snapshot per adapter version. Local recovery and cloud checkpoints share the export; local recovery receives a copy so callers cannot mutate the cache. Edits, undo, imported remote operations and adapter replacement invalidate it. This does not remove history or relax checkpoint-size limits.

Correctness tests assert preparation/export call counts and invalidation behavior instead of timing. They include real Loro edits, undo and remote updates, drag placement, custom-plugin registration and direct function replacement, same-ID theme-definition changes, snapshot round trips, and caller mutation protection.

## AI streaming response processing (2026-12-11)

Run `pnpm exec vitest run --config vitest.ai-performance.config.ts` after a frozen install. This separate benchmark uses the real provider SSE reader, partial-output parser and final quality repair with a fixture model response. It makes no hosted model requests. Each run records the source SHA, dirty flag, Node/OS/CPU, one warmup, five timed samples, p50/p95, structured-output parse counts and final-output SHA-256. Run it without concurrent builds or tests. Ordinary correctness tests do not include it.

The fixture has 101 topics with notes, 31,253 output characters, 3,907 deltas of up to eight characters and 250,877 SSE bytes. Its optional `plan` is absent. Previously the preview throttle advanced only after emitting a changed field, so a missing plan caused every delta to reparse the complete prefix. The throttle now advances on each attempt, including incomplete JSON and absent or unchanged fields. EOF still parses the full response and runs the same quality checks.

The following paired measurements used baseline `9e492d2` and this change on the same Windows host (Windows `10.0.26300`, AMD EPYC 9V74, Node `26.13.0`, pnpm `12.21.0`). The optimized source was uncommitted during measurement. Both variants used the identical benchmark and no concurrent build/test workload during the recorded runs.

| Arrival schedule | Baseline p50 / p95 | Optimized p50 / p95 | p50 speedup | Structured-output parses |
| --- | ---: | ---: | ---: | ---: |
| All deltas in one burst | 1,796.68 / 2,063.71 ms | 21.11 / 27.13 ms | 85.0× | 3,908 → 2 |
| Logical 10 ms between deltas | 2,484.41 / 2,845.73 ms | 131.03 / 135.68 ms | 19.0× | 3,908 → 436 |

The logical clock controls preview scheduling without sleeping; timings measure local CPU processing and async overhead, not the simulated 39-second stream duration. Necessary SSE-frame JSON decoding is excluded from the parse count but included in elapsed time. The burst's cumulative structured-output parse input fell from 61,131,060 to 31,267 characters. Every sample asserted the entire final map equals the fixture and produced SHA-256 `51c5ee0b7305a9a50ab703e5677015fd9a39c2ea9675d0c0d80a5cc7aca20b28`.

These measurements do **not** establish a 100× end-to-end AI speedup. They exclude provider inference, search, network latency, React, canvas layout and persistence. Model selection, prompts, output limits, grounding and final repair are unchanged. Previews remain token-driven at the existing 90/120/180 ms intervals; a paused stream does not receive a separate timed preview flush. Regression tests cover absent and unchanged fields, final message suffixes, complete maps and removal of ungrounded citations/images.

The chat panel also combines received text deltas into one state update per animation frame, with a timer fallback for suspended frames. A deterministic test verifies 1,000 deltas produce one text publication with exactly the same ordered Unicode text; this is a work-count reduction, not a measured render-speed multiplier. Completion uses the SDK's full result, while failure/cancellation retain their existing terminal messages and dispose queued previews. Browser regressions check streamed text, final content and sources in IndexedDB, plus failure/cancellation followed by another turn. Background timer throttling remains browser-controlled.
