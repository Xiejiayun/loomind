import { afterEach, describe, expect, it, vi } from "vitest";
import {
  extractImageSourceEvidence,
  matchImagesBySourceEvidence,
  resolveImageEvidence,
  type ImageEvidenceCandidate,
  type ImageSourceEvidence,
} from "../worker/ai-image-evidence.js";
import type { SearchImageResult, SearchSource } from "../worker/ai-search.js";
import monetReplay from "./fixtures/monet-image-replay.json";

const ngaSource = "https://www.nga.gov/artworks/61379-woman-parasol-madame-monet-and-her-son";
const ngaService = "https://api.nga.gov/iiif/99758d9d-c10b-4d02-a198-7e49afb1f3a6";
const wheatSource = "https://publications.artic.edu/node/135598";
const liliesSource = "https://www.musee-orangerie.fr/en/node/33";
const node = (path: string, title: string, source: string): ImageEvidenceCandidate => ({ path, title, depth: 2, isLeaf: true, citationUrls: [source] });
const image = (imageUrl: string, title = "img-1"): SearchImageResult => ({ imageUrl, title, domain: new URL(imageUrl).hostname });

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("citation-backed image evidence", () => {
  it("joins the NGA published primary-image UUID to a cited object independent of IIIF rendition size", () => {
    // This catalogue identity is from NGA's pinned public dataset, not a model
    // translation: NationalGalleryOfArt/opendata@16889609.../data/published_images.csv.
    const candidate = node("0-0", "《撑阳伞的女人》", ngaSource);
    const photo = image(`${ngaService}/full/!800,800/0/default.jpg`);
    const evidence = [{ sourceUrl: ngaSource, title: "Woman with a Parasol", imageUrls: [ngaService] }];
    expect(matchImagesBySourceEvidence([candidate], [photo], evidence).get(candidate.path)).toEqual({ ...photo, sourceUrl: ngaSource, title: "Woman with a Parasol" });
    expect(matchImagesBySourceEvidence([{ ...candidate, citationUrls: ["https://www.nga.gov/collection/art-object-page.61379.html"] }], [photo], evidence).size).toBe(1);
    expect(matchImagesBySourceEvidence([candidate], [image(ngaService.replace("99758", "99759"))], evidence).size).toBe(0);
  });

  it("requires work-title and author evidence across languages, and leaves unrelated images unassigned", () => {
    const candidates = [node("0-0", "《麦垛》系列", wheatSource), node("0-1", "《睡莲》系列", liliesSource)];
    const wheat = image("https://upload.wikimedia.org/Claude_Monet_-_Stacks_of_Wheat.jpg", "img-4");
    const lilies = image("https://images.example.com/claude-monet/water-lilies.jpg", "img-6");
    const evidence: ImageSourceEvidence[] = [
      { sourceUrl: wheatSource, title: "Stacks of Wheat", creator: "Claude Monet" },
      { sourceUrl: liliesSource, title: "The Water Lilies", description: "The Water Lilies by Claude Monet at the museum." },
    ];
    const matched = matchImagesBySourceEvidence(candidates, [wheat, lilies, image("https://images.example.com/vincent-van-gogh/water-lilies.jpg")], evidence);
    expect([...matched.keys()]).toEqual(["0-0", "0-1"]);
    expect(matched.get("0-0")?.imageUrl).toBe(wheat.imageUrl);
    expect(matched.get("0-1")?.imageUrl).toBe(lilies.imageUrl);
    expect(matchImagesBySourceEvidence(candidates, [image("https://images.example.com/water-lilies.jpg")], evidence).size).toBe(0);
    expect(matchImagesBySourceEvidence(candidates, [lilies], [{ sourceUrl: liliesSource, title: "Water Lilies" }]).size).toBe(0);
  });

  it("rejects ambiguous nodes, roots, categories, unrelated pages, and contradictory image provenance", () => {
    const photo = image(`${ngaService}/full/!800,800/0/default.jpg`);
    const evidence = [{ sourceUrl: ngaSource, title: "Woman with a Parasol", imageUrls: [ngaService] }];
    const leaf = node("0-1", "《撑阳伞的女人》", ngaSource);
    expect(matchImagesBySourceEvidence([leaf, { ...leaf, path: "0-2" }], [photo], evidence).size).toBe(0);
    expect(matchImagesBySourceEvidence([{ ...leaf, depth: 0 }, { ...leaf, isLeaf: false }], [photo], evidence).size).toBe(0);
    expect(matchImagesBySourceEvidence([{ ...leaf, citationUrls: [ngaSource.replace("61379", "61378")] }], [photo], evidence).size).toBe(0);
    expect(matchImagesBySourceEvidence([leaf], [{ ...photo, sourceUrl: wheatSource }], evidence).size).toBe(0);
  });

  it("does not strip identifying query values or match duplicate renditions twice", () => {
    const url = "https://museum.example.org/artwork?id=61379";
    const a = node("0-0", "A", url);
    const b = node("0-1", "B", url.replace("61379", "61380"));
    const photo = image(`${ngaService}/full/!800,800/0/default.jpg`);
    const evidence = [{ sourceUrl: `${url}&utm_source=search#image`, title: "Woman", imageUrls: [ngaService] }];
    expect([...matchImagesBySourceEvidence([a, b], [photo, image(`${ngaService}/full/!400,400/0/default.jpg`)], evidence).keys()]).toEqual([a.path]);
  });

  it("extracts primary metadata and schema artwork fields, but never invents an image URL", () => {
    const html = `<html><head><title>Fallback</title><meta property="og:title" content="Stacks of Wheat | Art Institute"><meta content="Claude Monet &amp; his work" name="description"><meta property="og:image" content="https://images.example.org/claude-monet-stacks-of-wheat.jpg"><script type="application/ld+json">{"@type":"Painting","name":"Stacks of Wheat","creator":{"name":"Claude Monet"}}</script></head></html>`;
    expect(extractImageSourceEvidence(html, wheatSource)).toEqual({ sourceUrl: wheatSource, title: "Stacks of Wheat", description: "Claude Monet & his work", creator: "Claude Monet", imageUrls: ["https://images.example.org/claude-monet-stacks-of-wheat.jpg"] });
    expect(extractImageSourceEvidence('<meta property="og:image" content="http://127.0.0.1/a.jpg">', wheatSource)).toBeUndefined();
    expect(extractImageSourceEvidence('<script type="application/ld+json">[{"@type":"Painting","name":"A","image":"https://images.example.org/a.jpg"},{"@type":"Painting","name":"B","image":"https://images.example.org/b.jpg"}]</script>', wheatSource)).toBeUndefined();
    expect(extractImageSourceEvidence('<script type="application/ld+json">{"@type":"Painting","name":"A","url":"https://museum.example.org/other","image":"https://images.example.org/a.jpg"}</script>', wheatSource)).toBeUndefined();
  });

  it("rejects artwork lists split across multiple JSON-LD scripts and keeps OG primary metadata separate", () => {
    const scripts = '<script type="application/ld+json">{"@type":"Painting","name":"Water Lilies","creator":"Claude Monet","image":"https://images.example.org/lilies.jpg"}</script>' +
      '<script type="application/ld+json">{"@type":"Painting","name":"Stacks of Wheat","creator":"Claude Monet","image":"https://images.example.org/wheat.jpg"}</script>';
    expect(extractImageSourceEvidence(scripts, liliesSource)).toBeUndefined();
    const primary = '<meta property="og:title" content="Water Lilies"><meta property="og:image" content="https://images.example.org/lilies.jpg">';
    expect(extractImageSourceEvidence(primary + scripts, liliesSource)).toEqual({
      sourceUrl: liliesSource, title: "Water Lilies", description: "", creator: "", imageUrls: ["https://images.example.org/lilies.jpg"],
    });
  });

  it("does not mix conflicting schema title/creator with the OG primary image", () => {
    const primary = '<meta property="og:title" content="Water Lilies"><meta property="og:image" content="https://images.example.org/lilies.jpg">';
    const unrelated = '<script type="application/ld+json">{"@type":"Painting","name":"Stacks of Wheat","creator":"Claude Monet","image":"https://images.example.org/wheat.jpg"}</script>';
    expect(extractImageSourceEvidence(primary + unrelated, liliesSource)).toEqual({
      sourceUrl: liliesSource, title: "Water Lilies", description: "", creator: "", imageUrls: ["https://images.example.org/lilies.jpg"],
    });
    const translated = '<script type="application/ld+json">{"@type":"Painting","name":"Les Nymphéas","creator":"Claude Monet","image":"https://images.example.org/lilies.jpg"}</script>';
    expect(extractImageSourceEvidence(primary + translated, liliesSource)).toMatchObject({ title: "Les Nymphéas", creator: "Claude Monet" });
  });

  it("uses grounded search title/context without fetching when all candidates are resolved", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    const source: SearchSource = { url: wheatSource, title: "Claude Monet - Stacks of Wheat", domain: "publications.artic.edu", sourceType: "official" };
    const photo = image("https://images.example.com/Claude-Monet-Stacks-of-Wheat.jpg");
    const result = await resolveImageEvidence([node("0-0", "《麦垛》", wheatSource)], [photo], [source], new AbortController().signal);
    expect(result.get("0-0")?.imageUrl).toBe(photo.imageUrl);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("only fetches supported cited catalogue pages and refuses redirects without following them", async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 302, headers: { Location: "http://127.0.0.1/admin" } }));
    vi.stubGlobal("fetch", fetcher);
    const candidates = [
      node("0-0", "Safe", wheatSource), node("0-1", "Private", "https://127.0.0.1/artworks/61379"),
      node("0-2", "Fake", "https://www.nga.gov.evil.example/artworks/61379"), node("0-3", "Port", "https://www.nga.gov:444/artworks/61379"),
    ];
    expect((await resolveImageEvidence(candidates, [image("https://images.example.org/a.jpg")], [], new AbortController().signal)).size).toBe(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(wheatSource, expect.objectContaining({ redirect: "manual" }));
  });

  it("matches exact primary-image metadata from a bounded catalogue response", async () => {
    const source = ngaSource.replace("61379", "77777");
    const service = ngaService.replace("99758", "99759");
    const fetcher = vi.fn(async () => new Response(`<title>Test artwork</title><meta property="og:image" content="${service}/full/!200,200/0/default.jpg">`, { headers: { "content-type": "text/html; charset=UTF-8" } }));
    vi.stubGlobal("fetch", fetcher);
    const result = await resolveImageEvidence([node("0-0", "测试作品", source)], [image(`${service}/full/!800,800/0/default.jpg`)], [], new AbortController().signal);
    expect(result.size).toBe(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("keeps cached deterministic assignments when other catalogue pages are unavailable or oversized", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("error", { headers: { "content-type": "text/html", "content-length": String(1024 * 1024) } })));
    const result = await resolveImageEvidence(
      [node("0-0", "《撑阳伞的女人》", ngaSource), node("0-1", "《麦垛》", wheatSource)],
      [image(`${ngaService}/full/!800,800/0/default.jpg`), image("https://images.example.org/unknown.jpg")], [], new AbortController().signal,
      [{ sourceUrl: ngaSource, title: "Woman with a Parasol", imageUrls: [ngaService] }],
    );
    expect([...result.keys()]).toEqual(["0-0"]);
  });

  it("aborts a hung fetch even if the upstream ignores its signal", async () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    const controller = new AbortController();
    const result = resolveImageEvidence([node("0-0", "《麦垛》", wheatSource)], [image("https://images.example.org/a.jpg")], [], controller.signal);
    controller.abort(new Error("cancelled"));
    await expect(result).rejects.toThrow("cancelled");
  });

  it("publishes confirmed matches before optional metadata hits the overall deadline", async () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    const progress = vi.fn();
    const controller = new AbortController();
    const result = resolveImageEvidence(
      [node("0-0", "《撑阳伞的女人》", ngaSource), node("0-1", "《麦垛》", wheatSource)],
      [image(`${ngaService}/full/!800,800/0/default.jpg`), image("https://images.example.org/unknown.jpg")], [], controller.signal, [], progress,
    );
    expect(progress).toHaveBeenCalledTimes(1);
    expect([...progress.mock.calls[0][0].keys()]).toEqual(["0-0"]);
    controller.abort(new Error("overall deadline"));
    await expect(result).rejects.toThrow("overall deadline");
  });

  it("replays all 16 original Monet nodes and seven image candidates with every live metadata request unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("catalogue unavailable"); }));
    const candidates: ImageEvidenceCandidate[] = [];
    const visit = (item: { title: string; citations?: { url: string }[]; children: unknown[] }, path = "0", depth = 0) => {
      candidates.push({ path, title: item.title, depth, isLeaf: item.children.length === 0, citationUrls: item.citations?.map((citation) => citation.url) });
      item.children.forEach((child, i) => visit(child as typeof item, `${path}-${i}`, depth + 1));
    };
    visit(monetReplay.map);
    expect(candidates).toHaveLength(16);
    expect(monetReplay.images).toHaveLength(7);
    const assignments = await resolveImageEvidence(candidates, monetReplay.images, monetReplay.sources as SearchSource[], new AbortController().signal);
    expect(Object.fromEntries([...assignments].map(([path, value]) => [path, monetReplay.images.find((original) => original.imageUrl === value.imageUrl)?.title]))).toEqual(monetReplay.expectedAssignments);
    // Re-running on only the unillustrated nodes must not attach any of the
    // remaining four candidates to another branch or reuse the three images.
    expect((await resolveImageEvidence(candidates.filter((candidate) => !assignments.has(candidate.path)), monetReplay.images.filter((candidate) => ![...assignments.values()].some((assigned) => assigned.imageUrl === candidate.imageUrl)), monetReplay.sources as SearchSource[], new AbortController().signal)).size).toBe(0);
  });

  it("does not borrow a creator from one uncorroborated source or conflicting artist corpus", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 403 })));
    const makeSource = (title: string, url: string): SearchSource => ({ title, url, domain: new URL(url).hostname, sourceType: "official" });
    const sources = [makeSource("Landscape by Claude Monet", ngaSource), makeSource("History of the Water Lilies cycle", liliesSource)];
    const photo = image("https://images.example.com/claude-monet/water-lilies.jpg");
    expect((await resolveImageEvidence([node("0-0", "《睡莲》", liliesSource)], [photo], sources, new AbortController().signal)).size).toBe(0);
    const conflicting = [...sources, makeSource("Monet paintings", "https://museum.example.org/monet"), makeSource("Landscapes by Vincent Van Gogh", "https://museum.example.org/gogh"), makeSource("Gogh paintings", "https://museum.example.org/gogh-paintings")];
    expect((await resolveImageEvidence([node("0-0", "《睡莲》", liliesSource)], [photo], conflicting, new AbortController().signal)).size).toBe(0);
  });

  it("does not count duplicate source cards, tracking URLs, or NGA object aliases as independent creator corroboration", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 403 })));
    const source: SearchSource = { title: "Woman with a Parasol by Claude Monet", url: ngaSource, domain: "nga.gov", sourceType: "official" };
    const sources: SearchSource[] = [
      source,
      { ...source, url: `${ngaSource}?utm_source=media#image` },
      { ...source, url: "https://www.nga.gov/collection/art-object-page.61379.html" },
      { title: "History of the Water Lilies cycle", url: liliesSource, domain: "musee-orangerie.fr", sourceType: "official" },
    ];
    const photo = image("https://images.example.com/claude-monet/water-lilies.jpg");
    expect((await resolveImageEvidence([node("0-0", "《睡莲》", liliesSource)], [photo], sources, new AbortController().signal)).size).toBe(0);
  });
});
