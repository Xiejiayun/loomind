import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildSearchPlan,
  mergeSearchImages,
  parseGrokMediaSearchResponse,
  searchWithProGateway,
  type SearchImageResult,
} from "../worker/ai-search.js";

const imageUrl = "https://images.example.org/claude-monet/water-lilies.jpg";
const sourceUrl = "https://www.musee-orangerie.fr/en/node/33";
const title = "Claude Monet — The Water Lilies";
const plan = buildSearchPlan({
  tier: "pro",
  intent: "generate_map",
  prompt: "莫奈的代表作品",
  targetTopicId: "root",
});

function parseParts(parts: unknown[], sources: unknown[] = []) {
  return parseGrokMediaSearchResponse({
    status: "completed",
    output: [
      { type: "web_search_call", status: "completed", action: { type: "search", sources } },
      { type: "message", content: parts },
    ],
  }, plan, { requireImageSearch: true });
}

function textPart(text: string) {
  return { type: "output_text", text };
}

function structuredPart(overrides: Record<string, unknown> = {}) {
  return textPart(JSON.stringify({ images: [{ image_url: imageUrl, source_url: sourceUrl, title, ...overrides }] }));
}

afterEach(() => vi.unstubAllGlobals());

describe("search image metadata merging", () => {
  it("repairs markdown placeholders with the structured title and source page from the same response", () => {
    const parsed = parseParts([
      textPart(`![img-1](${imageUrl})\n${structuredPart({ source_url: `${sourceUrl}#artwork` }).text}`),
    ], [{ url: sourceUrl, title: "The Water Lilies", snippet: "Monet's monumental paintings." }]);

    expect(parsed.images).toEqual([{ imageUrl, sourceUrl, title, domain: "images.example.org" }]);
    expect(parsed.sources).toContainEqual(expect.objectContaining({ url: sourceUrl, imageUrl }));
  });

  it.each([true, false])("keeps metadata regardless of whether structured results arrive first (%s)", (structuredFirst) => {
    const parts = [textPart(`![img-6](${imageUrl})`), structuredPart()];
    const parsed = parseParts(structuredFirst ? parts.reverse() : parts);
    expect(parsed.images).toEqual([{ imageUrl, sourceUrl, title, domain: "images.example.org" }]);
  });

  it("retains the original URL and enriches a size variant instead of adding a duplicate", () => {
    const firstUrl = `${imageUrl}?w=400&sig=abc`;
    const parsed = parseParts([
      textPart(`![Image 6](${firstUrl})`),
      structuredPart({ image_url: `${imageUrl}?w=1200&sig=abc` }),
    ]);
    expect(parsed.images).toEqual([{ imageUrl: firstUrl, sourceUrl, title, domain: "images.example.org" }]);
  });

  it("fills a missing source without replacing an established descriptive title or source", () => {
    const parsed = parseParts([
      textPart(`![${title}](${imageUrl})`),
      structuredPart({ title: "img-1" }),
      structuredPart({ title: "Conflicting later label", source_url: "https://example.org/unrelated-page" }),
    ]);
    expect(parsed.images).toEqual([{ imageUrl, sourceUrl, title, domain: "images.example.org" }]);
  });

  it("does not mistake the image URL itself for its source page", () => {
    const parsed = parseParts([structuredPart()], [
      { url: imageUrl, image_url: imageUrl, title: "img-1" },
    ]);
    expect(parsed.images).toEqual([{ imageUrl, sourceUrl, title, domain: "images.example.org" }]);
  });

  it.each([
    "https://127.0.0.1/artwork",
    "http://10.0.0.1/artwork",
    "https://localhost/artwork",
    "javascript:alert(1)",
    "not a URL",
  ])("rejects unsafe source metadata before accepting a later public page (%s)", (unsafeSource) => {
    const unsafe = parseParts([structuredPart({ source_url: unsafeSource, title: "img-1" })]);
    expect(unsafe.images[0].sourceUrl).toBeUndefined();
    const repaired = parseParts([
      structuredPart({ source_url: unsafeSource, title: "img-1" }),
      structuredPart(),
    ]);
    expect(repaired.images).toEqual([{ imageUrl, sourceUrl, title, domain: "images.example.org" }]);
  });

  it("keeps the existing image filters and title limit for structured duplicates", () => {
    const parsed = parseParts([
      structuredPart({ image_url: "https://127.0.0.1/private.png" }),
      structuredPart({ image_url: "http://images.example.org/photo.jpg" }),
      structuredPart({ image_url: "https://images.example.org/favicon.ico" }),
      structuredPart({ image_url: "invalid" }),
      structuredPart({ title: "A".repeat(200) }),
    ]);
    expect(parsed.images).toEqual([{ imageUrl, sourceUrl, title: "A".repeat(120), domain: "images.example.org" }]);
  });

  it("preserves richer metadata across search angles and providers without mutating their results", () => {
    const primary = Object.freeze({ imageUrl, title: "img-6", domain: "images.example.org" });
    const media = Object.freeze({ imageUrl, sourceUrl, title, domain: "images.example.org" });
    const distinct: SearchImageResult = {
      imageUrl: "https://images.example.org/monet/portrait.jpg",
      title: "Claude Monet portrait",
      domain: "images.example.org",
    };
    const merged = mergeSearchImages([primary, distinct], [media]);
    expect(merged).toEqual([{ imageUrl, sourceUrl, title, domain: "images.example.org" }, distinct]);
    expect(primary).toEqual({ imageUrl, title: "img-6", domain: "images.example.org" });
    expect(merged[0]).not.toBe(primary);
    expect(mergeSearchImages(merged, [primary, media])).toEqual(merged);
  });

  it("retains metadata from a later search angle in the returned pool and emitted search step", async () => {
    let callCount = 0;
    const fetch = vi.fn(async () => {
      const first = callCount++ === 0;
      return Response.json({
        status: "completed",
        output: [
          { type: "web_search_call", status: "completed", action: { type: "search" } },
          { type: "message", content: [{
            type: "output_image", image_url: imageUrl, title: first ? "img-6" : title,
            ...(first ? {} : { source_url: sourceUrl }),
          }] },
        ],
      });
    });
    vi.stubGlobal("fetch", fetch);
    const emit = vi.fn();
    const result = await searchWithProGateway({
      PRO_LLM_BASE_URL: "https://metadata-test.example/v1",
      PRO_LLM_API_KEY: "fixture-key",
      PRO_LLM_MODEL: "fixture-model",
    } as Env, {
      tier: "pro", intent: "generate_map", prompt: "Monet paintings", targetTopicId: "root",
    }, emit, new AbortController().signal, { researchMode: "deep" });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(result.images).toEqual([{ imageUrl, sourceUrl, title, domain: "images.example.org" }]);
    expect(emit).toHaveBeenCalledWith("step", expect.objectContaining({
      id: "web-search", status: "done", images: result.images,
    }));
  });
});
