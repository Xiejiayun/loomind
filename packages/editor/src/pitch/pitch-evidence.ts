import {
  collectAllTopics, collectPitchSlideSourceTopicIds, getPitchGroundedTextEntries, getSheetEvidenceStates, richTextToPlainText,
  type GroundedText, type MindmapSheet, type PitchSlideV2, type SlideSourceRef, type TopicCitation,
} from "@loomind/core";

export function findClaimKey(slide: PitchSlideV2, claim?: GroundedText): string | undefined {
  if (!claim) return undefined;
  const entries = getPitchGroundedTextEntries(slide);
  const exact = entries.find(entry => entry.grounded === claim);
  if (exact) return exact.key;
  const matching = entries.filter(({ grounded }) => grounded.text === claim.text &&
    JSON.stringify(grounded.sourceRefs) === JSON.stringify(claim.sourceRefs));
  return matching.length === 1 ? matching[0].key : undefined;
}

function citationFor(ref: SlideSourceRef, citations: readonly TopicCitation[]) {
  if (!ref.citationId) return undefined;
  const matches = citations.filter(citation => citation.id === ref.citationId && (!ref.locator || citation.locator === ref.locator));
  return matches.length === 1 ? matches[0] : undefined;
}

export function inspectPitchEvidence(sheet: MindmapSheet, slides: readonly PitchSlideV2[], slide: PitchSlideV2, selected?: string) {
  const topics = collectAllTopics(sheet);
  const states = getSheetEvidenceStates(sheet);
  const onStage = new Set(slides.filter(page => !page.hidden).flatMap(collectPitchSlideSourceTopicIds));
  const claims = getPitchGroundedTextEntries(slide);
  const claim = claims.find(entry => entry.key === selected)?.grounded;
  const refs = claim ? claim.sourceRefs : claims.flatMap(entry => entry.grounded.sourceRefs);
  const topicIds = new Set(claim && refs.length ? refs.map(ref => ref.topicId) : collectPitchSlideSourceTopicIds(slide));
  const citations = new Map<string, TopicCitation>();
  let unresolved = false;
  for (const ref of refs) {
    if (!ref.citationId) continue;
    const current = citationFor(ref, topics.get(ref.topicId)?.provenance?.citations ?? []);
    const captured = citationFor(ref, slide.sourceCitations ?? []);
    if (!current || (captured && (captured.sourceName !== current.sourceName || captured.quote !== current.quote))) {
      unresolved = true;
      continue;
    }
    citations.set(JSON.stringify([ref.topicId, current.id, current.locator]), current);
  }
  const related = sheet.relationships.flatMap(link => {
    const kind = link.semanticKind;
    if (kind !== "supports" && kind !== "contradicts") return [];
    const other = topicIds.has(link.toId) ? link.fromId : kind === "contradicts" && topicIds.has(link.fromId) ? link.toId : undefined;
    const topic = other && onStage.has(other) ? topics.get(other) : undefined;
    return topic ? [{ id: link.id, kind, title: richTextToPlainText(topic.title) }] : [];
  });
  const context = [...topicIds].map(id => {
    const topic = topics.get(id);
    return { id, title: topic && richTextToPlainText(topic.title), state: states.get(id)?.status ?? "missing",
      children: topic?.children.filter(child => onStage.has(child.id)).map(child => richTextToPlainText(child.title)) ?? [] };
  });
  const metrics = slide.blocks.flatMap(block => block.kind === "cards" ? block.items.filter(item => item.metric && (!claim || item.body === claim)) : []);
  const needsReview = unresolved || !citations.size || Boolean(slide.groundingWarnings?.length) ||
    (claim ? claim.epistemic : slide.headlineEpistemic) !== "source" || Boolean(claim?.groundingWarning) ||
    context.some(item => item.state !== "reviewed");
  return { claims, claim, context, related, metrics, citations: [...citations.values()], needsReview, unresolved };
}
