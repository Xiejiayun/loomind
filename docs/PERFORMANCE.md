# Editor performance measurements

Run `pnpm benchmark:editor` from the repository root after a frozen dependency install. The dedicated Vitest configuration includes only `benchmarks/editor.perf.ts`, so old validation copies in `.tmp` are never benchmarked. Ordinary correctness tests do not run this benchmark.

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
