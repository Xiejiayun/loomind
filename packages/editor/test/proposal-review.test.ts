import { describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createDocument, createSheet, createTopic, LayoutEngine, LocalImmerSyncAdapter } from "@loomind/core";
import { buildAiProposals, refreshAiProposalStatuses } from "@loomind/ai";
import { ProposalReviewDetails } from "../src/chrome/ProposalReviewDetails.js";
import { SpatialDiffBar, SpatialDiffLayer } from "../src/canvas/SpatialDiffLayer.js";

function fixture() {
  return createDocument([createSheet("s", "Decision", createTopic("root", "Decision", {
    children: [createTopic("a", "Save", { provenance: { origin: "ai", citations: [
      { id: "old", sourceName: "Old interview", sourceKind: "text", locator: "P1", quote: "Original evidence" },
    ] } })],
  }))]);
}

describe("proposal review visibility", () => {
  it("shows both removed and added original excerpts with their source labels", () => {
    const [item] = buildAiProposals(fixture(), "s", [{ kind: "setProvenance", targetTopicId: "a", origin: "ai", citations: [
      { id: "new", sourceName: "New report", sourceKind: "text", locator: "P2", quote: "Replacement evidence" },
    ] }]);
    const html = renderToStaticMarkup(React.createElement(ProposalReviewDetails, { proposal: item }));
    expect(html).toContain("Old interview");
    expect(html).toContain("Original evidence");
    expect(html).toContain("New report");
    expect(html).toContain("Replacement evidence");
    expect(html).toContain("P2");
    expect(html).toContain("<details");
  });

  it("keeps a removed target's conflict visible on the canvas and disables acceptance", () => {
    const adapter = new LocalImmerSyncAdapter(fixture());
    const items = buildAiProposals(adapter.getDocument(), "s", [{ kind: "setTitle", targetTopicId: "a", title: "Updated claim" }]);
    adapter.applyCommand({ type: "topic/delete", sheetId: "s", topicIds: ["a"] });
    const proposals = refreshAiProposalStatuses(adapter.getDocument(), items);
    const html = renderToStaticMarkup(React.createElement(SpatialDiffLayer, {
      layout: new LayoutEngine().compute(adapter.getDocument()), proposals, isDark: false,
      onAccept: () => {}, onReject: () => {},
    }));
    expect(html).toContain(`data-proposal-id="${items[0].id}"`);
    expect(html).toContain('data-proposal-review-status="conflict"');
    expect(html).toMatch(/<button[^>]*disabled=""/);
    expect(html).toContain("Updated claim");
  });

  it("keeps the review bar available when every proposal is blocked", () => {
    const [item] = buildAiProposals(fixture(), "s", [{ kind: "setNote", targetTopicId: "a", markdown: "Updated note" }]);
    const html = renderToStaticMarkup(React.createElement(SpatialDiffBar, {
      proposals: [{ ...item, status: "stale" }], isDark: false,
      onFocusTopic: () => {}, onAcceptAll: () => {}, onRejectAll: () => {},
    }));
    expect(html).toContain('role="region"');
    expect(html).toContain('role="status"');
    expect(html).toMatch(/<button[^>]*disabled=""/);
  });
});
