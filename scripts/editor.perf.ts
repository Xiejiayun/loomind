import { execFileSync } from "node:child_process";
import { cpus, platform, release } from "node:os";
import { expect, it } from "vitest";
import {
  applyMindmapCommand,
  canonicalJson,
  createDocument,
  createPitchTopicHashCache,
  createRichText,
  createSheet,
  createTopic,
  computePitchTopicHashes,
  LayoutEngine,
} from "../packages/core/src/index.js";
import { LoroSyncAdapter } from "../packages/core/src/store/loro-adapter.js";
import { createLayoutPreparer } from "../packages/editor/src/canvas/prepared-layout.js";
import { LiveDraft } from "../apps/web/src/drafts/live-draft.js";

const warmup = 5, samples = 21;
function measure(run: () => unknown) {
  for (let i = 0; i < warmup; i++) run();
  const times = Array.from({ length: samples }, () => {
    const start = performance.now(); run(); return performance.now() - start;
  }).sort((a, b) => a - b);
  return { p50_ms: times[Math.ceil(samples * 0.5) - 1], p95_ms: times[Math.ceil(samples * 0.95) - 1] };
}

it("records isolated stages for fixed 1,001- and 3,001-topic maps", () => {
  const results: Array<Record<string, unknown>> = [];
  for (const branches of [100, 300]) {
    const root = createTopic("root", "Root", { note: { format: "markdown", text: "Note" },
      children: Array.from({ length: branches }, (_, branch) => createTopic(`branch-${branch}`, "Branch", {
        children: Array.from({ length: 9 }, (_, leaf) => createTopic(`leaf-${branch}-${leaf}`, "Leaf")),
      })),
    });
    const doc = createDocument([createSheet("sheet", "Map", root)]);
    const adapter = new LoroSyncAdapter(doc, 1n), engine = new LayoutEngine();
    const place = engine.prepare(doc), prepare = createLayoutPreparer(engine);
    let revision = 0, metadata = doc;
    const prepared = prepare(metadata);
    const peer = LoroSyncAdapter.fromSnapshot(adapter.exportSnapshot(), 2n);
    const allIds: string[] = ["root"];
    for (let b = 0; b < branches; b++) {
      allIds.push(`branch-${b}`);
      for (let l = 0; l < 9; l++) allIds.push(`leaf-${b}-${l}`);
    }
    const collapseBatchCommands = Array.from({ length: branches }, (_, b) => ({
      type: "topic/toggleCollapse" as const,
      sheetId: "sheet",
      topicId: `branch-${b}`,
      collapsed: true,
    }));
    const expandBatchCommands = Array.from({ length: branches }, (_, b) => ({
      type: "topic/toggleCollapse" as const,
      sheetId: "sheet",
      topicId: `branch-${b}`,
      collapsed: false,
    }));
    const pitchCache = createPitchTopicHashCache();
    computePitchTopicHashes(doc.sheets[0], pitchCache);
    let undoToggle = false;
    let batchCollapsed = false;
    const incrementalEngine = new LayoutEngine();
    incrementalEngine.compute(doc, "sheet");
    const dirtyStyleA = applyMindmapCommand(doc, {
      type: "topic/setStyle",
      sheetId: "sheet",
      topicIds: [`leaf-${branches - 1}-8`],
      style: { fillColor: "#DBEAFEFF" },
    });
    const dirtyStyleB = applyMindmapCommand(dirtyStyleA.nextDoc, {
      type: "topic/setStyle",
      sheetId: "sheet",
      topicIds: [`leaf-${branches - 1}-8`],
      style: { fillColor: "#FEF3C7FF" },
    });
    let incrementalToggle = false;

    const stages: Record<string, () => unknown> = {
      command_rename: () => adapter.applyCommand({ type: "topic/setTitle", sheetId: "sheet", topicId: `leaf-${branches - 1}-8`, title: createRichText(`Title ${++revision}`) }),
      command_set_note: () => adapter.applyCommand({ type: "topic/setNote", sheetId: "sheet", topicId: `leaf-${branches - 1}-8`, text: `Note ${++revision}` }),
      command_toggle_collapse: () => adapter.applyCommand({ type: "topic/toggleCollapse", sheetId: "sheet", topicId: `branch-${branches - 1}` }),
      loro_undo_redo: () => {
        if (!undoToggle) {
          adapter.applyCommand({ type: "topic/setTitle", sheetId: "sheet", topicId: `leaf-${branches - 1}-8`, title: createRichText(`Undo ${++revision}`) });
          adapter.undo();
        } else {
          adapter.redo();
        }
        undoToggle = !undoToggle;
      },
      loro_remote_sync: () => {
        adapter.applyCommand({ type: "topic/setTitle", sheetId: "sheet", topicId: `leaf-${branches - 1}-8`, title: createRichText(`Sync ${++revision}`) });
        const delta = adapter.exportUpdates(peer.getVersion());
        return peer.importUpdates(delta);
      },
      bulk_set_style: () => applyMindmapCommand(doc, {
        type: "topic/setStyle",
        sheetId: "sheet",
        topicIds: allIds,
        style: { fillColor: revision++ % 2 === 0 ? "#EFF6FFFF" : "#FEF3C7FF" },
      }),
      outliner_batch_toggle: () => {
        batchCollapsed = !batchCollapsed;
        return adapter.applyCommand({
          type: "batch",
          commands: batchCollapsed ? collapseBatchCommands : expandBatchCommands,
        });
      },
      layout_prepare: () => engine.prepare(doc),
      layout_place: () => place(),
      layout_incremental_dirty: () => {
        incrementalToggle = !incrementalToggle;
        const target = incrementalToggle ? dirtyStyleA : dirtyStyleB;
        return incrementalEngine.compute(target.nextDoc, "sheet", { dirtyTopicIds: target.dirtyTopicIds });
      },
      metadata_layout: () => {
        metadata = { ...metadata, sheets: [{ ...metadata.sheets[0], rootTopic: { ...metadata.sheets[0].rootTopic, note: { format: "markdown", text: `Note ${++revision}` } } }] };
        return prepare(metadata);
      },
      pitch_topic_hashes_cached: () => {
        const edited = applyMindmapCommand(doc, {
          type: "topic/setTitle",
          sheetId: "sheet",
          topicId: `leaf-${branches - 1}-8`,
          title: createRichText(`Pitch ${++revision}`),
        });
        return computePitchTopicHashes(edited.nextDoc.sheets[0], pitchCache);
      },
      canonical_json: () => canonicalJson(adapter.getDocument()),
      snapshot_export: () => adapter.exportSnapshot(),
    };
    let liveAdapter: LoroSyncAdapter | undefined;
    const live = new LiveDraft(LoroSyncAdapter, "benchmark", "benchmark-map", "Benchmark", {
      open(next) { liveAdapter = next; }, peers() {}, refresh() {}, change() {},
    });
    live.show(adapter.getDocument());
    expect(live.captureHistory(liveAdapter!.getDocument())).toBeDefined();
    stages.local_snapshot_cached = () => live.captureHistory(liveAdapter!.getDocument());
    for (const [stage, run] of Object.entries(stages)) {
      results.push({ topics: 1 + branches * 10, stage, ...measure(run) });
      if (stage === "command_rename") {
        expect(adapter.getDocument().sheets[0].rootTopic.children[branches - 1].children[8].title)
          .toEqual(createRichText(`Title ${warmup + samples}`));
      }
    }
    expect(prepare(metadata)).toBe(prepared);
    live.close();
  }
  console.info(JSON.stringify({ event: "editor_performance", node: process.version, platform: platform(), os: release(), cpu: cpus()[0]?.model,
    source_sha: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    dirty: Boolean(execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim()), warmup, samples, results }));
});
