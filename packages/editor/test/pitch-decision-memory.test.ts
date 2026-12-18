import { expect, it } from "vitest";
import {
  createDocument, createSheet, createTopic, LocalImmerSyncAdapter, MindmapDocumentSchema, richTextToPlainText,
  safeParseMindmapDocument, validateDocumentInvariants, type MindmapDocument, type PitchSlideV2,
} from "@loomind/core";
import { LoroSyncAdapter } from "@loomind/core/loro";
import { getEditorMessages } from "../src/i18n.js";
import { resolveActivePitchDeck } from "../src/pitch/compiler.js";
import type { MeetingRecord } from "../src/pitch/copilot.js";
import { meetingPlayback, prepareMeeting } from "../src/pitch/meeting-memory.js";

const pitch = getEditorMessages("en").pitch;
const records: MeetingRecord[] = [
  { id: "review", kind: "decision", text: "Run the pilot", headline: "Proposal", sourceTopicId: "plan" },
  { id: "cost", kind: "objection", text: "Cost is high", headline: "Budget", sourceTopicId: "missing" },
  { id: "evidence", kind: "gap", text: "Need interviews", headline: "Results" },
  { id: "next", kind: "action", text: "Check adoption", headline: "Results", owner: " Morgan ", dueDate: "2027-01-12" },
];
function fixture() {
  const slides: PitchSlideV2[] = ["root", "plan", "hidden", "results"].map(id => ({
    slideId: "same", headline: id, hidden: id === "hidden", archetype: "structured-list", blocks: [],
    headlineEpistemic: "source", speakerNotes: { talkingPoints: ["Private notes"], caveatsAndSources: [] },
    sourceTopicIds: [id], sourceHashes: {},
  }));
  const sheet = createSheet("sheet", "Review", createTopic("root", "Launch", {
    children: [createTopic("plan", "Proposal"), createTopic("results", "Results")],
  }), { pitchDeck: {
    version: 2, deckId: "deck", generatedAt: "2026-12-01T00:00:00.000Z", title: "Review",
    theme: { themeId: "editorial-porcelain" }, mode: "offline_smart", slides,
  } });
  return createDocument([sheet]);
}

function command(doc: MindmapDocument) {
  const result = prepareMeeting(doc, records, "en", pitch);
  if ("error" in result) throw new Error(result.error);
  return result.command;
}

it("prepares without mutating, then inserts one undoable human summary with real tasks and valid source links", () => {
  const doc = fixture();
  const adapter = new LocalImmerSyncAdapter(doc);
  const insert = command(doc);
  expect(adapter.canUndo()).toBe(false);
  expect(doc.sheets[0].rootTopic.children).toHaveLength(2);
  expect(adapter.applyCommand(insert)).toBeUndefined();
  const saved = adapter.getDocument();
  expect(saved.sheets[0].pitchDeck).toBe(doc.sheets[0].pitchDeck);
  expect(validateDocumentInvariants(saved)).toEqual([]);
  const meeting = saved.sheets[0].rootTopic.children[2];
  expect(meeting.children.map(group => richTextToPlainText(group.title))).toEqual(["Decision", "Objection", "Evidence gap", "Action"]);
  const entries = meeting.children.map(group => group.children[0]);
  expect(entries[0].href).toEqual({ kind: "topic", target: "plan" });
  expect(entries[1].href).toBeUndefined();
  expect(entries[3].task).toEqual({ status: "todo", owner: "Morgan", dueDate: "2027-01-12" });
  expect(JSON.stringify(meeting)).not.toMatch(/Private notes|hidden/);
  expect(meeting.pitchMeeting?.pageHashes).toHaveLength(3);
  adapter.undo();
  expect(adapter.getDocument()).toEqual(doc);
  adapter.redo();
  expect(adapter.getDocument()).toEqual(saved);
});

it("round-trips the checkpoint through Loro and both document parsers, excluding the insert itself, notes and hidden pages", () => {
  const adapter = new LoroSyncAdapter(fixture(), 100n);
  expect(adapter.applyCommand(command(adapter.getDocument()))).toBeUndefined();
  const restored = LoroSyncAdapter.fromSnapshot(adapter.exportSnapshot(), 101n).getDocument();
  const parsed = safeParseMindmapDocument(JSON.parse(JSON.stringify(restored)));
  if (!parsed.success) throw new Error("Invalid binary round trip");
  expect(MindmapDocumentSchema.parse(restored)).toEqual(parsed.data);
  const sheet = parsed.data.sheets[0];
  const slides = sheet.pitchDeck!.slides;
  slides[1].speakerNotes.talkingPoints = ["For the speaker"];
  slides[2].headline = "Do not show";
  expect(meetingPlayback(sheet, slides)).toMatchObject({ changed: [], pages: [0, 1, 3] });
  slides[3].headline = "New result";
  expect(meetingPlayback(sheet, slides)).toMatchObject({ changed: [3], pages: [3, 0, 1] });
  sheet.rootTopic.children[0].subtitle = "Revised plan";
  expect(meetingPlayback(sheet, slides)?.changed).toEqual([0, 1, 3]);
});

it("checks an auto-generated deck against the recorded map without persisting a deck or hiding later edits", () => {
  const doc = fixture();
  delete doc.sheets[0].pitchDeck;
  const adapter = new LoroSyncAdapter(doc, 102n);
  expect(adapter.applyCommand(command(adapter.getDocument()))).toBeUndefined();
  const reopened = LoroSyncAdapter.fromSnapshot(adapter.exportSnapshot(), 103n);
  const changes = () => {
    const saved = reopened.getDocument();
    const { slides } = resolveActivePitchDeck(saved, { locale: "en" });
    return meetingPlayback(saved.sheets[0], slides)?.changed;
  };
  expect(reopened.getDocument().sheets[0].pitchDeck).toBeUndefined();
  expect(changes()).toEqual([]);
  expect(reopened.applyCommand({ type: "topic/setSubtitle", sheetId: "sheet", topicId: "plan", subtitle: "Revised scope" })).toBeUndefined();
  expect(changes()?.length).toBeGreaterThan(0);
});

it("matches repeated pages once, ignores reorder, and rejects an oversized checkpoint in both parsers", () => {
  const adapter = new LocalImmerSyncAdapter(fixture());
  expect(adapter.applyCommand(command(adapter.getDocument()))).toBeUndefined();
  const doc = structuredClone(adapter.getDocument());
  const sheet = doc.sheets[0];
  const slides = sheet.pitchDeck!.slides;
  expect(meetingPlayback(sheet, [slides[3], slides[1], slides[1], slides[0]])).toMatchObject({ changed: [2], pages: [2, 0, 1, 3] });
  const baseline = sheet.rootTopic.children[2].pitchMeeting!;
  baseline.pageHashes = Array(31).fill(baseline.pageHashes[0]);
  expect(safeParseMindmapDocument(doc).success).toBe(false);
  expect(MindmapDocumentSchema.safeParse(doc).success).toBe(false);
});

it("rejects an empty review and keeps invalid owners out of the document", () => {
  const doc = fixture();
  const slides = doc.sheets[0].pitchDeck!.slides;
  expect(meetingPlayback(doc.sheets[0], slides)).toBeNull();
  for (const items of [[], [{ ...records[0], text: " " }], [{ ...records[3], owner: "A".repeat(81) }]]) {
    expect(prepareMeeting(doc, items, "en", pitch)).toEqual({ error: pitch.meetingInvalid });
  }
});
