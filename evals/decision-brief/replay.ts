/* global structuredClone */
import assert from "node:assert/strict";
import { TextDecoder } from "node:util";
import { inflateRawSync } from "node:zlib";
import {
  createDeliverableSnapshot, createDocument, createRichText, createSheet, createTopic, findTopicLocation,
  getDeliverableFingerprint, getTopicEvidenceState, importLoomindBackup, isDeliverableSnapshotCurrent,
  LocalImmerSyncAdapter, PitchDeckV2Schema, richTextToPlainText, validateDocumentInvariants,
} from "../../packages/core/src/index.js";
import { executeRemoteAiStream } from "../../packages/ai/src/actions.js";
import { applyAiProposalsBatch } from "../../packages/ai/src/proposals.js";
import type { AiStreamEvent, AiStreamRequest, AiTransport } from "../../packages/ai/src/protocol.js";
import { createDecisionBriefDelivery } from "../../packages/editor/src/chrome/decision-brief.js";
import { exportPitchV2ToPptx } from "../../packages/editor/src/pitch/pptx-export.js";
import { createTaskEvidence, type EvaluationTask } from "./dataset.js";

/** These messages are prerecorded authored fixtures, never recorded model output. */
export const demoDefinitions = [
  { taskId: "conflict-01", slug: "priority-dispute", title: "优先级争议", draftConclusion: "保存故障与模板机会需要分别验证", caveat: "先修保存是待决策建议；30%激活提升只是未验证目标" },
  { taskId: "conflict-02", slug: "feedback-synthesis", title: "用户反馈综合", draftConclusion: "两组访谈提示不同问题，需分别开展后续研究", caveat: "两批样本及提问不同，不能合并分母或推出全体用户排名" },
  { taskId: "conflict-03", slug: "product-tradeoffs", title: "产品方案取舍", draftConclusion: "两个方案的费用、延迟和恢复能力需要分别比较", caveat: "负载不同，延迟不可直接排名；方案B的恢复能力尚未测试" },
] as const;
export type DemoDefinition = typeof demoDefinitions[number];

function fixtureTransport(events: AiStreamEvent[], requests: AiStreamRequest[]): AiTransport {
  return { async *stream(request) {
    requests.push(structuredClone(request));
    for (const event of events) yield structuredClone(event);
  } };
}

/** Read the real generated ZIP, including compressed PPTX slide notes. */
export function readPptxXml(bytes: Uint8Array): Record<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  assert(end >= 0, "PPTX ZIP directory is missing");
  let offset = view.getUint32(end + 16, true);
  const files: Record<string, string> = {};
  for (let count = 0; count < view.getUint16(end + 10, true); count++) {
    const method = view.getUint16(offset + 10, true), size = view.getUint32(offset + 20, true);
    const nameLength = view.getUint16(offset + 28, true), extraLength = view.getUint16(offset + 30, true), commentLength = view.getUint16(offset + 32, true);
    const local = view.getUint32(offset + 42, true);
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const raw = bytes.subarray(start, start + size);
    assert(method === 0 || method === 8, `Unsupported PPTX ZIP method: ${method}`);
    if (name.endsWith(".xml")) files[name] = decoder.decode(method === 8 ? inflateRawSync(raw) : raw);
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

function xmlText(xml: string): string {
  return xml.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}

/** Exercise SDK state transitions and real exporters, without calling a model. */
export async function replayDemo(task: EvaluationTask, demo: DemoDefinition) {
  assert.equal(task.id, demo.taskId);
  const { passages, sourceTask } = await createTaskEvidence(task);
  const sheetId = `${task.id}-sheet`;
  const adapter = new LocalImmerSyncAdapter(createDocument([createSheet(sheetId, task.title, createTopic(`${task.id}-root`, task.title))]));
  const requests: AiStreamRequest[] = [];
  const previews: AiStreamEvent[] = [];
  const checks: string[] = [];
  const timeline: Array<{ stage: string; detail: string }> = [];
  const check = (name: string, assertion: () => void) => { assertion(); checks.push(name); };
  // Deliberately hostile transport metadata proves the SDK restores originals by
  // passage identity. It is not a test of a model's ability to select evidence.
  const forged = passages.map((passage) => ({ ...passage, sourceName: "FORGED_SOURCE", locator: "§999", quote: "FORGED_QUOTE" }));
  const draftEvents: AiStreamEvent[] = [
    { event: "map_patch", data: { partial: { recommendedStructure: "mindmap", root: { title: task.title, children: [
      { title: demo.draftConclusion, origin: "ai", citations: forged },
      ...passages.map((passage) => ({ title: passage.quote, origin: "source" as const, citations: [passage] })),
      { title: demo.caveat, origin: "ai", citations: passages },
    ] } } } },
    { event: "done", data: { summary: "Authored synthetic draft fixture completed; no model ran.", appliedCount: 1 } },
  ];
  await executeRemoteAiStream({ adapter, sheetId, tier: "pro", intent: "generate_map", prompt: task.question, locale: task.language,
    sourceTask, sourcePassages: passages, transport: fixtureTransport(draftEvents, requests), onEvent: (event) => previews.push(structuredClone(event)),
  });
  const draftDocument = structuredClone(adapter.getDocument());
  const claimId = draftDocument.sheets[0].rootTopic.children[0].id;
  const claim = () => findTopicLocation(adapter.getDocument().sheets[0], claimId)!.topic;
  check("draft uses exact canonical citations and source ownership", () => {
    assert.deepEqual(claim().provenance?.citations, passages);
    assert.equal(claim().provenance?.evidenceBinding?.sources?.length, passages.length);
    assert.equal(getTopicEvidenceState(adapter.getDocument().sheets[0], claimId).status, "bound");
    assert(!JSON.stringify(previews).includes("FORGED_"));
  });
  timeline.push({ stage: "draft", detail: "executeRemoteAiStream consumed explicitly authored events; evidence is bound, not human reviewed." });

  const proposalEvents: AiStreamEvent[] = [
    { event: "commands", data: { ops: [
      { kind: "setTitle", targetTopicId: claimId, title: task.editRequest.beforeClaim },
      { kind: "setProvenance", targetTopicId: claimId, origin: "ai", citations: forged },
    ] } },
    { event: "done", data: { summary: "Authored safe revision fixture; awaiting acceptance.", appliedCount: 2 } },
  ];
  const getProposals = () => executeRemoteAiStream({ adapter, sheetId, tier: "pro", intent: "chat", locale: task.language,
    prompt: "Clarify the scope supported by the selected passages. Preserve all limitations.", reviewMode: true,
    sourceTask, sourcePassages: passages, transport: fixtureTransport(proposalEvents, requests),
  });
  const proposalResult = await getProposals();
  const proposals = proposalResult.proposals ?? [];
  check("review proposals do not mutate the document", () => {
    assert(proposals.length > 0);
    assert.deepEqual(adapter.getDocument(), draftDocument);
    assert(!JSON.stringify(proposals).includes("FORGED_"));
  });
  timeline.push({ stage: "proposals", detail: "reviewMode emitted pending proposals; the draft stayed unchanged." });
  const acceptedReport = applyAiProposalsBatch(adapter, proposals);
  const acceptedDocument = structuredClone(adapter.getDocument());
  check("accepted title and evidence apply together", () => {
    assert(acceptedReport.outcomes.length > 0 && acceptedReport.outcomes.every((item) => item.status === "accepted"));
    assert.equal(richTextToPlainText(claim().title), task.editRequest.beforeClaim);
    assert.equal(getTopicEvidenceState(adapter.getDocument().sheets[0], claimId).status, "bound");
    assert.deepEqual(claim().provenance?.citations, passages);
  });
  timeline.push({ stage: "accepted", detail: "applyAiProposalsBatch accepted the authored supported revision." });

  const lateProposals = (await getProposals()).proposals ?? [];
  adapter.applyCommand({ type: "topic/setTitle", sheetId, topicId: claimId, title: createRichText(task.editRequest.afterClaim) });
  const editedDocument = structuredClone(adapter.getDocument());
  const staleState = getTopicEvidenceState(editedDocument.sheets[0], claimId);
  check("unsupported manual semantic edit invalidates the evidence checkpoint", () => {
    assert.equal(staleState.status, task.editRequest.expectedEvidenceState);
    assert(staleState.reasons.includes("content"));
    assert.deepEqual(claim().provenance?.citations, passages);
  });
  const staleReport = applyAiProposalsBatch(adapter, lateProposals);
  check("late proposals cannot overwrite the manual edit", () => {
    assert(lateProposals.length > 0);
    assert(staleReport.outcomes.every((item) => item.status === "stale"));
    assert.equal(staleReport.appliedCount, 0);
    assert.deepEqual(adapter.getDocument(), editedDocument);
  });
  timeline.push({ stage: "edited-and-stale", detail: "The intentionally unsupported manual title remains visible with stale evidence; queued proposals were rejected as stale." });

  const snapshot = createDeliverableSnapshot(adapter.getDocument(), {
    sheetId, mapId: sourceTask.mapId, generatedAt: "2026-12-12T00:00:00Z",
  });
  const delivery = createDecisionBriefDelivery(snapshot, task.language, "light");
  check("frozen Memo and Pitch expose stale evidence without certifying it", () => {
    assert(snapshot.evidence.coverage.stale >= 1);
    assert.equal(snapshot.evidence.coverage.reviewed, 0);
    assert(PitchDeckV2Schema.safeParse(delivery.deck).success);
    assert(delivery.memo.includes("内容已变化，待重新核对"));
    const warned = delivery.deck.slides.filter((slide) => slide.groundingWarnings?.some((warning) => warning.key === "evidence:review-required"));
    assert(warned.length > 0 && warned.every((slide) => slide.headlineEpistemic !== "source"));
  });
  const frozenJson = JSON.stringify(snapshot);
  const deliveryJson = JSON.stringify(delivery);
  adapter.applyCommand({ type: "topic/setTitle", sheetId, topicId: claimId, title: createRichText("LIVE_EDIT_AFTER_FREEZE") });
  check("later live changes cannot enter frozen deliverables", () => {
    assert.equal(isDeliverableSnapshotCurrent(snapshot, adapter.getDocument()), false);
    assert.equal(JSON.stringify(snapshot), frozenJson);
    assert.equal(JSON.stringify(delivery), deliveryJson);
    assert(!deliveryJson.includes("LIVE_EDIT_AFTER_FREEZE"));
    assert.equal(delivery.sourceSnapshot.fingerprint, snapshot.fingerprint);
  });
  const pptx = await exportPitchV2ToPptx(snapshot.document, delivery.deck, `${demo.slug}.pptx`, {
    locale: task.language, sheetId, outputMode: "uint8array", sourceSnapshot: delivery.sourceSnapshot,
  });
  assert(pptx instanceof Uint8Array, "PPTX exporter must return real bytes");
  const xml = readPptxXml(pptx);
  const notes = Object.entries(xml).filter(([name]) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(name)).map(([, content]) => xmlText(content));
  check("actual PPTX notes preserve complete originals and the snapshot fingerprint", () => {
    assert(notes.length > 0 && notes.every((note) => note.includes(snapshot.fingerprint)));
    for (const passage of passages) {
      assert(delivery.memo.includes(passage.quote));
      assert(notes[0].includes(passage.quote), `PPTX omitted original passage ${passage.id}`);
    }
    assert(notes[0].includes("内容已变化，待重新核对"));
    assert(!JSON.stringify(xml).includes("LIVE_EDIT_AFTER_FREEZE"));
  });
  const backup = JSON.stringify(snapshot.document, null, 2);
  const restored = importLoomindBackup(backup);
  check("native backup restores exactly the captured content and evidence state", () => {
    assert.deepEqual(restored, snapshot.document);
    assert.deepEqual(validateDocumentInvariants(restored), []);
    assert.equal(getDeliverableFingerprint(restored, sheetId), snapshot.fingerprint);
    assert.equal(getTopicEvidenceState(restored.sheets[0], claimId).status, "stale");
    assert(!backup.includes("LIVE_EDIT_AFTER_FREEZE"));
  });
  check("all stream requests retain the exact source task and sources-only scope", () => {
    assert.equal(requests.length, 3);
    assert(requests.every((request) => request.sourceTask?.selectionHash === sourceTask.selectionHash && request.sourceTask?.mode === "sources_only"));
  });
  timeline.push({ stage: "frozen-delivery", detail: "The real Memo/Pitch/PPTX exporters and backup importer consumed one local snapshot. No cloud revision, publication or human review is asserted." });
  return {
    demo, task, passages, sourceTask, draftEvents, proposalEvents, requests, previews,
    draftDocument, proposals, acceptedReport, acceptedDocument, editedDocument, staleState, staleReport,
    snapshot, delivery, pptx, backup, timeline,
    report: {
      fixtureKind: "authored-synthetic-transport-events", modelExecution: "not-run", competitorEvaluation: "not-run", humanScoring: "not-run",
      taskId: task.id, demo: demo.slug, synthetic: true, machineChecks: checks.map((name) => ({ name, passed: true })),
      fingerprint: snapshot.fingerprint, snapshotClock: "fixed fixture timestamp, not a cloud save time",
      limitations: ["Checks measure SDK behavior, not model reasoning or user preference.", "A bound citation is not proof that a claim is true.", "The stale exported title is intentionally unsupported and must not be used as a decision recommendation."],
    },
  };
}
