import { createHash } from "node:crypto";
import {
  createDocument, createSheet, createTopic, PitchDeckV2Schema,
  type GroundedText, type InlineAsset, type MindmapDocument, type PitchSlideV2,
} from "@mindmap/core";

export const identityRootTitle = "Synthetic source identity map";
export const identitySharedSlideId = "repeated-slide";

function detail(marker: string): GroundedText {
  return {
    text: `${marker}: ` + "Preserve the complete original observation and review its evidence before approving this conclusion. ".repeat(3) + `END-${marker}`,
    epistemic: "synthesis", sourceRefs: [],
  };
}

function slide(headline: string, blocks: PitchSlideV2["blocks"], archetype: PitchSlideV2["archetype"] = "structured-list"): PitchSlideV2 {
  return {
    slideId: identitySharedSlideId, archetype, headline, headlineEpistemic: "synthesis", blocks,
    speakerNotes: { talkingPoints: [`Authored notes for ${headline}.`], caveatsAndSources: ["Synthetic identity fixture; no real claims."] },
    sourceTopicIds: [], sourceHashes: {},
  };
}

function document(kind: string, slides: PitchSlideV2[], assets: InlineAsset[] = []): MindmapDocument {
  const doc = createDocument([createSheet("identity-sheet", identityRootTitle, createTopic("identity-root", identityRootTitle))]);
  doc.assets = Object.fromEntries(assets.map(asset => [asset.resourceId, asset]));
  doc.sheets[0].pitchDeck = {
    version: 2, deckId: `SYNTHETIC-identity-${kind}`, title: `Synthetic ${kind} identity`, mode: "hybrid_edited",
    theme: { themeId: "editorial-porcelain" }, generatedAt: "2026-12-12T00:00:00.000Z", slides,
  };
  // Repeated IDs are legal input, not a malformed fixture to normalize away.
  PitchDeckV2Schema.parse(doc.sheets[0].pitchDeck);
  return doc;
}

export function duplicateBlocksFixture(): MindmapDocument {
  return document("blocks", [slide("Independent repeated blocks", ["A", "B"].map(block => ({
    kind: "bullets", id: "same-block", items: [0, 1].map(item => ({
      lead: `BLOCK-${block} item ${item}`, detail: detail(`BLOCK-${block}-ITEM-${item}`),
    })),
  })))]);
}

function image(resourceId: string, color: string): InlineAsset {
  const bytes = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="${color}"/></svg>`);
  return { resourceId, mimeType: "image/svg+xml", dataBase64: bytes.toString("base64"),
    sha256: createHash("sha256").update(bytes).digest("hex"), width: 40, height: 30 };
}

export function duplicateCardsFixture(): MindmapDocument {
  const assets = [image("identity-image-a", "#2563eb"), image("identity-image-b", "#dc2626")];
  return document("cards", [slide("Independent repeated cards", [{
    kind: "cards", id: "cards", items: ["A", "B", "C"].map((marker, index) => ({
      id: index < 2 ? "same-card" : "third-card", title: `CARD-${marker} original title`,
      body: { ...detail(`CARD-${marker}`), epistemic: "placeholder" as const,
        placeholderPrompt: `Verify the independent CARD-${marker} claim`, groundingWarning: `Pending CARD-${marker} evidence` },
      ...(index < 2 ? { imageResourceId: assets[index].resourceId, imageAlt: `CARD-${marker} original image` } : {}),
    })),
  }], "bento-grid"), {
    ...slide("Independent repeated quadrant items", [{
      kind: "quadrant", id: "quadrant", xAxis: ["Low effort", "High effort"], yAxis: ["Low impact", "High impact"],
      items: ["A", "B", "C"].map((marker, index) => ({
        id: index < 2 ? "same-quadrant-item" : "third-quadrant-item", label: `QUADRANT-${marker} original label`,
        quadrant: index === 1 ? "q2" as const : "q1" as const, rationale: detail(`QUADRANT-${marker}`),
      })),
    }], "quadrant-2x2"), slideId: "quadrant-page",
  }], assets);
}

export function duplicateSlidesFixture(): MindmapDocument {
  return document("slides", ["HIDDEN", "PAGE-A", "PAGE-B"].map((marker, index) => ({
    ...slide(`${marker} original headline`, [{ kind: "bullets", id: "same-block", items: [{ lead: `${marker} original body` }] }]),
    ...(index === 0 ? { hidden: true } : {}),
  })));
}
