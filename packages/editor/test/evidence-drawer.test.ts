import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createSheet, createTopic, createTopicEvidenceBinding, getTopicEvidenceState } from "@loomind/core";
import { EvidenceDrawer, type EvidenceDrawerProps } from "../src/chrome/EvidenceDrawer.js";
import { getEditorMessages } from "../src/i18n.js";

const messages = getEditorMessages().evidence;

function fixture() {
  const topic = createTopic("claim", "Users need reliable saving", {
    provenance: { origin: "human", citations: [{ id: "p1", sourceName: "Interview", sourceKind: "text", quote: "I could not save." }] },
  });
  const sheet = createSheet("sheet", "Decision", topic);
  return { topic, sheet };
}

function render(props: Partial<EvidenceDrawerProps> = {}) {
  return renderToStaticMarkup(React.createElement(EvidenceDrawer, {
    topic: fixture().topic, isDark: false, readOnly: false, onClose: () => {},
    onReviewEvidence: () => {}, onSetEvidenceRequired: () => {}, ...props,
  }));
}

describe("evidence drawer review semantics", () => {
  it("does not present human authorship or a stored checkpoint as a computed review", () => {
    const { topic, sheet } = fixture();
    expect(render({ topic })).toContain(messages.stateUnbound);
    topic.provenance!.evidenceBinding = createTopicEvidenceBinding(sheet, topic.id, { kind: "reviewed" })!;
    const html = render({ topic });
    expect(html).toContain(messages.stateUnbound);
    expect(html).not.toContain(messages.stateReviewed);
    expect(html).toContain("I could not save.");
  });

  it("shows stale comparison and starts with review confirmation collapsed", () => {
    const { topic, sheet } = fixture();
    topic.provenance!.evidenceBinding = createTopicEvidenceBinding(sheet, topic.id, { kind: "reviewed" })!;
    topic.note = { format: "markdown", text: "A changed claim qualification" };
    const html = render({ topic, evidenceState: getTopicEvidenceState(sheet, topic.id) });
    expect(html).toContain(messages.stateStale);
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain(messages.reviewConfirm);
  });

  it("hides mutation controls in read-only hosts while retaining evidence", () => {
    const html = render({ readOnly: true });
    expect(html).toContain("Interview");
    expect(html).toContain("I could not save.");
    expect(html).not.toContain(messages.reviewAction);
    expect(html).not.toContain('type="checkbox"');
  });

  it("shows the canonical source identity and version in read-only citation details", () => {
    const { topic, sheet } = fixture();
    topic.provenance!.evidenceBinding = createTopicEvidenceBinding(sheet, topic.id, { kind: "generated",
      sources: [{ citationId: "p1", passageId: "p1", sourceId: "source-interview", versionId: "version-original" }],
    })!;
    const html = render({ topic, readOnly: true });
    expect(html).toContain("source-interview");
    expect(html).toContain("version-original");
    expect(html).toContain(messages.sourceIdentity);
    expect(html).not.toContain(messages.reviewAction);
  });

  it("lets an uncited claim enter the evidence-required denominator", () => {
    const html = render({ topic: createTopic("uncited", "An unsupported assumption") });
    expect(html).toContain(messages.stateNone);
    expect(html).toContain(messages.requiredLabel);
    expect(html).toContain('type="checkbox"');
    expect(html).not.toContain(messages.reviewAction);
  });
});
