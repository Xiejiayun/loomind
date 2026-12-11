import { describe, expect, it } from "vitest";
import {
  compileSmartPitchDeck,
  createDocument,
  createSheet,
  createTopic,
} from "@loomind/core";
import { defaultPitchIntentForSheet } from "../src/pitch/actions.js";

function makeDocument(title: string, branchTitle = "Context") {
  return createDocument([
    createSheet("sheet", title, createTopic("root", title, {
      children: [createTopic("branch", branchTitle)],
    })),
  ]);
}

describe("Pitch scenario inference", () => {
  it.each([
    "Quarterly Business Plan",
    "Startup Operating Plan",
    "Marketing Strategy",
    "Department Priorities",
    "Customer Cart Improvements",
  ])("does not interpret letters inside %s as an art guide", (title) => {
    for (const doc of [makeDocument(title), makeDocument("Business Plan", title)]) {
      expect(compileSmartPitchDeck(doc, { locale: "en" }).intent?.scenario).toBe("executive_briefing");
      expect(defaultPitchIntentForSheet(doc, undefined, "en").scenario).toBe("executive_briefing");
    }
  });

  it.each([
    "Art",
    "Modern Paintings",
    "Artists and Artworks",
    "Museum Guide",
    "A History of Cities",
    "Gallery Tours",
    "Travel Itineraries",
    "艺术赏析课程",
  ])("keeps genuine guide vocabulary in %s", (title) => {
    const doc = makeDocument(title);
    expect(compileSmartPitchDeck(doc, { locale: "en" }).intent?.scenario).toBe("teaching_explainer");
    expect(defaultPitchIntentForSheet(doc, undefined, "en").scenario).toBe("teaching_explainer");
  });
});
