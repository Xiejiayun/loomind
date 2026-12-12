import { describe, expect, it } from "vitest";
import {
  applyMindmapCommand,
  createDocument,
  createRichText,
  createSheet,
  createTopic,
  createTopicEvidenceBinding,
  EvidenceBindingSchema,
  formatProvenanceBadge,
  getSheetEvidenceStates,
  getTopicEvidenceHashes,
  getTopicEvidenceState,
  importLoomindBackup,
  isTopicEvidenceRequired,
  LocalImmerSyncAdapter,
  MindmapDocumentSchema,
  safeParseMindmapDocument,
  TopicProvenanceSchema,
  type EvidenceBinding,
  type MindmapTopic,
} from "../src/index.js";
import { LoroSyncAdapter } from "../src/store/loro-adapter.js";

const sources = [{ citationId: "src-a-p1", sourceId: "source-a", versionId: "v1", passageId: "src-a-p1" }];

function fixture(kind: EvidenceBinding["kind"] = "generated") {
  const topic = createTopic("claim", "Investigate saving before adding templates", {
    note: { format: "markdown", text: "A suggestion, not an established cause." },
    properties: [{ key: "period", value: "next week", kind: "text" }],
    provenance: {
      origin: "ai",
      citations: [{ id: "src-a-p1", sourceName: "Interview", sourceKind: "text", locator: "L3", quote: "I could not save.", url: "https://example.test/notes?t=4", firstLine: 3 }],
    },
  });
  const parent = createTopic("option", "First-use experience", { children: [topic] });
  const sheet = createSheet("sheet", "Decision", createTopic("root", "Next iteration", {
    children: [parent, createTopic("other", "Templates")],
  }));
  const binding = createTopicEvidenceBinding(sheet, topic.id, { kind, sources, reviewedAt: "2026-12-12T00:00:00.000Z" })!;
  topic.provenance!.evidenceBinding = binding;
  return { sheet, topic, parent, binding, doc: createDocument([sheet]) };
}

describe("evidence binding freshness, not truth", () => {
  it("keeps generated binding distinct from explicit review and legacy authorship", () => {
    const { sheet, topic, binding } = fixture();
    expect(binding.contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(binding.citationsHash).toMatch(/^[a-f0-9]{64}$/);
    expect(binding.contextHash).toMatch(/^[a-f0-9]{64}$/);
    expect(binding.reviewedAt).toBeUndefined();
    expect(getTopicEvidenceState(sheet, topic.id)).toEqual({ status: "bound", reasons: [] });
    topic.provenance!.origin = "human";
    expect(getTopicEvidenceState(sheet, topic.id).status).toBe("bound");
    delete topic.provenance!.evidenceBinding;
    expect(getTopicEvidenceState(sheet, topic.id).status).toBe("unbound");
    topic.provenance!.evidenceBinding = createTopicEvidenceBinding(sheet, topic.id, { kind: "reviewed", reviewedAt: "2026-12-12T00:00:00Z" })!;
    expect(getTopicEvidenceState(sheet, topic.id).status).toBe("reviewed");
    expect(topic.provenance!.origin).toBe("human");
    expect(getTopicEvidenceState(sheet, "missing").status).toBe("missing");
    expect(getTopicEvidenceState(sheet, "root").status).toBe("none");
    expect(formatProvenanceBadge({ origin: "human" }).label).toBe("HUMAN");
  });

  it.each([
    ["title", (topic: MindmapTopic) => { topic.title = createRichText("Saving was proven to cause churn"); }],
    ["note", (topic: MindmapTopic) => { topic.note = { format: "markdown", text: "It was proven." }; }],
    ["property", (topic: MindmapTopic) => { topic.properties![0].value = "next quarter"; }],
    ["conditional label", (topic: MindmapTopic) => { topic.edgeLabel = "only if paid"; }],
  ] as const)("invalidates substantive %s edits", (_label, change) => {
    const { sheet, topic } = fixture("reviewed");
    change(topic);
    expect(getTopicEvidenceState(sheet, topic.id)).toEqual({ status: "stale", reasons: ["content"] });
  });

  it.each([
    ["URL", (topic: MindmapTopic) => { topic.provenance!.citations![0].url = "https://example.test/notes?t=400"; }],
    ["kind", (topic: MindmapTopic) => { topic.provenance!.citations![0].sourceKind = "pdf"; }],
    ["quote", (topic: MindmapTopic) => { topic.provenance!.citations![0].quote = "I could save."; }],
    ["position", (topic: MindmapTopic) => { topic.provenance!.citations![0].firstLine = 30; }],
    ["version", (topic: MindmapTopic) => { topic.provenance!.evidenceBinding!.sources![0].versionId = "v2"; }],
  ] as const)("compares complete canonical citation %s, not just an allowed ID", (_label, change) => {
    const { sheet, topic } = fixture();
    change(topic);
    expect(getTopicEvidenceState(sheet, topic.id)).toEqual({ status: "stale", reasons: ["citations"] });
  });

  it("does not invalidate visual edits, title marks, folding, source order or sibling reordering", () => {
    const { sheet, topic } = fixture();
    topic.style = { fillColor: "#FF0000FF" };
    topic.manualOffset = { dx: 120, dy: 80 };
    topic.customWidth = 240;
    topic.collapsed = true;
    topic.title.content[0].content![0].marks = [{ type: "bold" }];
    sheet.rootTopic.children.reverse();
    topic.provenance!.evidenceRequired = false;
    expect(getTopicEvidenceState(sheet, topic.id).status).toBe("bound");
  });

  it("invalidates a changed parent claim, relocation, and semantic relationships but not line appearance", () => {
    const { sheet, topic, parent } = fixture();
    parent.title = createRichText("Returning enterprise users");
    expect(getTopicEvidenceState(sheet, topic.id).reasons).toEqual(["context"]);
    parent.title = createRichText("First-use experience");
    expect(getTopicEvidenceState(sheet, topic.id).status).toBe("bound");
    parent.children = [];
    sheet.rootTopic.children[1].children.push(topic);
    expect(getTopicEvidenceState(sheet, topic.id).reasons).toEqual(["context"]);
    topic.provenance!.evidenceBinding = createTopicEvidenceBinding(sheet, topic.id, { kind: "generated", sources })!;
    sheet.relationships.push({ id: "relation", fromId: topic.id, toId: parent.id, semanticKind: "contradicts", title: "contrary observation" });
    expect(getTopicEvidenceState(sheet, topic.id).reasons).toEqual(["context"]);
    topic.provenance!.evidenceBinding = createTopicEvidenceBinding(sheet, topic.id, { kind: "generated", sources })!;
    sheet.relationships[0].style = { strokeColor: "#00FF00FF", strokeWidth: 3 };
    expect(getTopicEvidenceState(sheet, topic.id).status).toBe("bound");
    sheet.relationships[0].semanticKind = "supports";
    expect(getTopicEvidenceState(sheet, topic.id).status).toBe("stale");
  });

  it("preserves a prior checkpoint on ordinary provenance edits and restores it with undo", () => {
    const { doc, binding } = fixture("reviewed");
    const adapter = new LocalImmerSyncAdapter(doc);
    adapter.applyCommand({ type: "topic/setProvenance", sheetId: "sheet", topicId: "claim", provenance: { origin: "ai", citations: [] } });
    let topic = adapter.getDocument().sheets[0].rootTopic.children[0].children[0];
    expect(topic.provenance!.evidenceBinding).toEqual(binding);
    expect(isTopicEvidenceRequired(topic)).toBe(true);
    expect(getTopicEvidenceState(adapter.getDocument().sheets[0], "claim").status).toBe("stale");
    adapter.undo();
    expect(getTopicEvidenceState(adapter.getDocument().sheets[0], "claim").status).toBe("reviewed");
    adapter.applyCommand({ type: "topic/setProvenance", sheetId: "sheet", topicId: "claim", provenance: { ...topic.provenance!, evidenceRequired: false } });
    topic = adapter.getDocument().sheets[0].rootTopic.children[0].children[0];
    expect(isTopicEvidenceRequired(topic)).toBe(false);
    expect(getTopicEvidenceState(adapter.getDocument().sheets[0], "claim").status).toBe("stale");
  });

  it("persists reviewed bindings in backup, fast and full validation, Loro deltas and undo", () => {
    const { doc, sheet, topic } = fixture("reviewed");
    topic.provenance!.evidenceRequired = false;
    const backup = importLoomindBackup(JSON.stringify(doc));
    expect(getTopicEvidenceState(backup.sheets[0], topic.id).status).toBe("reviewed");
    expect(safeParseMindmapDocument(doc)).toEqual({ success: true, data: MindmapDocumentSchema.parse(doc) });
    const source = new LoroSyncAdapter(doc, 11n);
    const peer = LoroSyncAdapter.fromSnapshot(source.exportSnapshot(), 12n);
    source.applyCommand({ type: "topic/setTitle", sheetId: sheet.id, topicId: topic.id, title: createRichText("An edited claim") });
    peer.importUpdates(source.exportUpdates(peer.getVersion()));
    expect(getTopicEvidenceState(peer.getDocument().sheets[0], topic.id).status).toBe("stale");
    source.undo();
    peer.importUpdates(source.exportUpdates(peer.getVersion()));
    expect(getTopicEvidenceState(peer.getDocument().sheets[0], topic.id).status).toBe("reviewed");
    expect(peer.getDocument().sheets[0].rootTopic.children[0].children[0].provenance!.evidenceRequired).toBe(false);
    expect([...getSheetEvidenceStates(peer.getDocument().sheets[0])]).toContainEqual(["claim", { status: "reviewed", reasons: [] }]);
  });

  it("round-trips an older writer dropping extensions as unbound, never reviewed", () => {
    const { doc } = fixture("reviewed");
    const old = JSON.parse(JSON.stringify(doc));
    // The pre-extension reader was a stripping Zod object with these two fields.
    const legacySchema = TopicProvenanceSchema.omit({ evidenceBinding: true, evidenceRequired: true });
    old.sheets[0].rootTopic.children[0].children[0].provenance = legacySchema.parse(old.sheets[0].rootTopic.children[0].children[0].provenance);
    const reopened = importLoomindBackup(JSON.stringify(old));
    expect(getTopicEvidenceState(reopened.sheets[0], "claim").status).toBe("unbound");
  });

  it.each(["version", "digest", "review time", "source count", "duplicate source"])("rejects malformed or oversized binding %s identically at trusted readers", (field) => {
    const { doc, binding } = fixture("reviewed");
    const malformed = structuredClone(binding) as unknown as Record<string, unknown>;
    if (field === "version") malformed.version = 2;
    if (field === "digest") malformed.contentHash = "short";
    if (field === "review time") delete malformed.reviewedAt;
    if (field === "source count") malformed.sources = Array.from({ length: 13 }, (_, i) => ({ ...sources[0], citationId: `id${i}` }));
    if (field === "duplicate source") malformed.sources = [sources[0], sources[0]];
    const topic = doc.sheets[0].rootTopic.children[0].children[0];
    topic.provenance!.evidenceBinding = malformed as unknown as EvidenceBinding;
    expect(EvidenceBindingSchema.safeParse(malformed).success).toBe(false);
    expect(MindmapDocumentSchema.safeParse(doc).success).toBe(false);
    expect(safeParseMindmapDocument(doc).success).toBe(false);
    const clean = fixture().doc;
    const result = applyMindmapCommand(clean, { type: "topic/setProvenance", sheetId: "sheet", topicId: "claim", provenance: topic.provenance });
    expect(result.rejected?.code).toBe("INVALID_COMMAND");
    expect(result.nextDoc).toBe(clean);
  });

  it("cannot bind missing/uncited claims or source mappings to another passage", () => {
    const { sheet } = fixture();
    expect(createTopicEvidenceBinding(sheet, "absent", { kind: "generated" })).toBeNull();
    expect(createTopicEvidenceBinding(sheet, "root", { kind: "reviewed" })).toBeNull();
    expect(createTopicEvidenceBinding(sheet, "claim", { kind: "generated", sources: [{ ...sources[0], passageId: "other" }] })).toBeNull();
    expect(getTopicEvidenceHashes(sheet, "absent")).toBeNull();
    expect(getTopicEvidenceHashes(sheet, "root")?.contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(sheet.rootTopic.children[0].children[0].provenance!.evidenceBinding).toMatchObject(getTopicEvidenceHashes(sheet, "claim")!);
  });

  it("includes summary coverage and floating ancestry in context, with lossless provenance commands", () => {
    const { sheet, topic } = fixture();
    const summaryTopic = createTopic("summary-topic", "Evidence summary", { provenance: structuredClone(topic.provenance) });
    sheet.summaries.push({ id: "summary", parentId: "root", startIndex: 0, endIndex: 0, brace: "curly", topic: summaryTopic });
    summaryTopic.provenance!.evidenceBinding = createTopicEvidenceBinding(sheet, summaryTopic.id, { kind: "reviewed", sources })!;
    expect(getTopicEvidenceState(sheet, summaryTopic.id).status).toBe("reviewed");
    topic.note = { format: "markdown", text: "A changed descendant inside the summarized branch" };
    expect(getTopicEvidenceState(sheet, summaryTopic.id).reasons).toEqual(["context"]);
    summaryTopic.provenance!.evidenceBinding = createTopicEvidenceBinding(sheet, summaryTopic.id, { kind: "reviewed", sources })!;
    sheet.summaries[0].endIndex = 1;
    expect(getTopicEvidenceState(sheet, summaryTopic.id).reasons).toEqual(["context"]);
    const adapter = new LocalImmerSyncAdapter(createDocument([sheet]));
    adapter.applyCommand({ type: "topic/setProvenance", sheetId: sheet.id, topicId: summaryTopic.id, provenance: { ...summaryTopic.provenance!, evidenceRequired: true } });
    expect(adapter.getDocument().sheets[0].summaries[0].topic.provenance!.evidenceRequired).toBe(true);
    const floated = applyMindmapCommand(adapter.getDocument(), { type: "topic/detachToFloating", sheetId: sheet.id, topicId: "claim", pos: { x: 10, y: 30 } }).nextDoc;
    expect(getTopicEvidenceState(floated.sheets[0], "claim").reasons).toContain("context");
    const reopened = LoroSyncAdapter.fromSnapshot(new LoroSyncAdapter(floated).exportSnapshot());
    expect(reopened.getDocument().sheets[0].summaries[0].topic.provenance).toEqual(adapter.getDocument().sheets[0].summaries[0].topic.provenance);
  });
});
