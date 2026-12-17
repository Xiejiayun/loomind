import {
  collectAllTopics, computePitchMeetingPages, createTopic, generateId, validateDocumentInvariants,
  type Locale, type MindmapCommand, type MindmapDocument, type MindmapSheet, type MindmapTopic, type PitchSlideV2,
} from "@loomind/core";
import type { EditorMessages } from "../locales/types.js";
import { resolveActivePitchDeck } from "./compiler.js";
import { recordKinds, type MeetingRecord } from "./copilot.js";

type PitchWords = EditorMessages["pitch"];

export function meetingLabels(pitch: PitchWords) {
  return { decision: pitch.meetingDecision, objection: pitch.meetingObjection, gap: pitch.meetingGap, action: pitch.meetingAction };
}

export function prepareMeeting(
  doc: MindmapDocument, records: MeetingRecord[], locale: Locale, pitch: PitchWords,
): { command: MindmapCommand } | { error: string } {
  const sheet = doc.sheets.find(entry => entry.id === doc.activeSheetId);
  if (!sheet || !records.length || records.some(item => !item.text.trim() || (item.owner?.length ?? 0) > 80)) {
    return { error: pitch.meetingInvalid };
  }
  const labels = meetingLabels(pitch);
  const topics = collectAllTopics(sheet);
  const now = new Date();
  const groups = recordKinds.flatMap(kind => {
    const entries = records.filter(item => item.kind === kind);
    if (!entries.length) return [];
    return [createTopic(generateId(), labels[kind], {
      children: entries.map(item => createTopic(generateId(), item.text.trim(), {
        provenance: { origin: "human" },
        ...(item.headline && { subtitle: item.headline }),
        ...(item.sourceTopicId && topics.has(item.sourceTopicId) && {
          href: { kind: "topic", target: item.sourceTopicId },
        }),
        ...(kind === "action" && { task: {
          status: "todo", ...(item.owner?.trim() && { owner: item.owner.trim() }), ...(item.dueDate && { dueDate: item.dueDate }),
        } }),
      })),
    })];
  });
  const meeting = createTopic(generateId("meeting"), pitch.meetingMemory + " · " + now.toLocaleDateString(locale), {
    children: groups, provenance: { origin: "human" },
  });
  const root = sheet.rootTopic;
  const projected = { ...sheet, rootTopic: { ...root, children: [...root.children, meeting] } };
  const projectedDoc = { ...doc, sheets: doc.sheets.map(entry => entry === sheet ? projected : entry) };
  const [violation] = validateDocumentInvariants(projectedDoc);
  if (violation) return { error: violation.message };
  const { slides } = resolveActivePitchDeck(projectedDoc, { sheetId: sheet.id, locale });
  meeting.pitchMeeting = {
    version: 1, recordedAt: now.toISOString(), pageHashes: computePitchMeetingPages(projected, slides).map(page => page.hash),
  };
  return { command: { type: "topic/insertSubtrees", sheetId: sheet.id, parentId: root.id, topics: [meeting] } };
}

export function meetingPlayback(sheet: MindmapSheet, slides: PitchSlideV2[]) {
  let latest: MindmapTopic | undefined;
  for (const topic of sheet.rootTopic.children) {
    if (topic.pitchMeeting && topic.pitchMeeting.recordedAt >= (latest?.pitchMeeting?.recordedAt ?? "")) latest = topic;
  }
  if (!latest?.pitchMeeting) return null;
  const previous = [...latest.pitchMeeting.pageHashes];
  const changed: number[] = [];
  const unchanged: number[] = [];
  for (const { sourceIndex, hash } of computePitchMeetingPages(sheet, slides)) {
    const found = previous.indexOf(hash);
    if (found === -1) changed.push(sourceIndex);
    else {
      previous.splice(found, 1);
      unchanged.push(sourceIndex);
    }
  }
  return { latest, changed, pages: [...changed, ...unchanged] };
}
