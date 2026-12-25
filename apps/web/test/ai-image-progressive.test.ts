import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyProgressiveMediaEnrichment,
  buildSystemPrompt,
  pickBestMatchingImageForTarget,
  resolveLateChatMediaOps,
  type GroundedAiRequest,
  type StreamEmit,
} from "../worker/ai-providers.js";
import { AiGenerationError } from "../worker/ai-lifecycle.js";

type TestNode = {
  title: string;
  image?: { url: string; alt?: string };
  children?: TestNode[];
  citations?: { id: string; url: string }[];
};
type TestMap = { title: string; root: TestNode };
const sourceUrl = "https://museum.example.org/collection/work-123";
const verifiedImage = "https://images.example.org/collection/work-123.jpg";
const unmatchedImage = "https://images.example.org/collection/unknown-987.jpg";

function makeMap(): TestMap {
  return {
    title: "作品导览",
    root: {
      title: "作品导览",
      children: [
        { title: "《睡莲》", citations: [{ id: "citation-1", url: sourceUrl }] },
        { title: "《麦垛》" },
      ],
    },
  };
}

function makeRequest(): GroundedAiRequest {
  return {
    tier: "pro", intent: "generate_map", prompt: "作品导览", targetTopicId: "root", locale: "en",
    searchResults: [],
    searchImages: [
      { imageUrl: verifiedImage, sourceUrl, title: "img-1", domain: "images.example.org" },
      { imageUrl: unmatchedImage, title: "img-2", domain: "images.example.org" },
    ],
  };
}

function matcherEnv(name: string): Env {
  return {
    PRO_LLM_BASE_URL: `https://${name}.example/v1`,
    PRO_LLM_API_KEY: "fixture-key", PRO_LLM_MODEL: "fixture-model", PRO_LLM_API_MODE: "chat",
  } as Env;
}

function emptyMatcherResponse(): Response {
  return Response.json({ choices: [{ message: { content: JSON.stringify({ assignments: [] }) } }] });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("progressive image enrichment", () => {
  it("publishes a deterministic image before requesting the semantic matcher, which receives only remaining candidates", async () => {
    const timeline: string[] = [];
    const patches: TestMap[] = [];
    const requests: { nodes: { path: string }[]; images: { imageUrlHint: string }[] }[] = [];
    const fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      timeline.push("matcher");
      const body = JSON.parse(String(init?.body)) as { messages: { content: string }[] };
      requests.push(JSON.parse(body.messages[1].content));
      return emptyMatcherResponse();
    });
    vi.stubGlobal("fetch", fetch);
    const original = makeMap();
    const originalCopy = structuredClone(original);
    const emit: StreamEmit = (event, data) => {
      if (event === "map_patch") {
        timeline.push("patch");
        patches.push((data as { partial: TestMap }).partial);
      }
    };
    const result = await applyProgressiveMediaEnrichment(matcherEnv("progressive-order"), makeRequest(), original, emit, new AbortController().signal);

    expect(timeline).toEqual(["patch", "matcher"]);
    expect(requests[0].nodes.some((node) => node.path === "0-0")).toBe(false);
    expect(requests[0].images).toHaveLength(1);
    expect(requests[0].images[0].imageUrlHint).toContain("unknown");
    expect(patches[0].root.children?.[0].image?.url).toBe(verifiedImage);
    expect(result.attachedCount).toBe(1);
    expect(original).toEqual(originalCopy);
  });

  it("preserves already published evidence when the remaining matcher exhausts the overall deadline", async () => {
    const controller = new AbortController();
    const progress: TestMap[] = [];
    const emit = vi.fn<StreamEmit>();
    const fetch = vi.fn(() => {
      controller.abort(new AiGenerationError("UPSTREAM_TIMEOUT", "generation deadline"));
      return new Promise<Response>(() => { /* An upstream may ignore cancellation. */ });
    });
    vi.stubGlobal("fetch", fetch);
    const result = await applyProgressiveMediaEnrichment(
      matcherEnv("progressive-timeout"), makeRequest(), makeMap(), emit, controller.signal,
      (map) => progress.push(map as TestMap),
    );

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(progress).toHaveLength(1);
    expect(progress[0].root.children?.[0].image?.url).toBe(verifiedImage);
    expect(result.enrichedMap).toEqual(progress[0]);
    expect(result.attachedCount).toBe(1);
    expect(emit).toHaveBeenLastCalledWith("step", expect.objectContaining({
      id: "media-enrich", status: "done", count: 1,
      title: "Found 2 images · assigned 1 · pending 1",
      detail: "matching timed out; preserved 1 evidence matches",
    }));
  });

  it("publishes pre-fetched evidence even if background image search hangs until the overall deadline", async () => {
    const request = makeRequest();
    request.searchImages = [request.searchImages![0]];
    request.pendingMediaSearch = new Promise(() => { /* Background provider never responds. */ });
    request.cancelPendingMediaSearch = vi.fn();
    const controller = new AbortController();
    const patches: TestMap[] = [];
    let published!: () => void;
    const firstPatch = new Promise<void>((resolve) => { published = resolve; });
    const emit: StreamEmit = (event, data) => {
      if (event === "map_patch") {
        patches.push((data as { partial: TestMap }).partial);
        published();
      }
    };
    const enrichment = applyProgressiveMediaEnrichment(undefined, request, makeMap(), emit, controller.signal);
    await firstPatch;
    expect(patches[0].root.children?.[0].image?.url).toBe(verifiedImage);
    controller.abort(new AiGenerationError("UPSTREAM_TIMEOUT", "generation deadline"));
    const result = await enrichment;
    expect(result.attachedCount).toBe(1);
    expect(result.enrichedMap).toEqual(patches[0]);
    expect(request.cancelPendingMediaSearch).toHaveBeenCalledTimes(1);
  });

  it("uses provenance arriving with background media to assign its new image without a semantic model", async () => {
    const request = makeRequest();
    request.searchImages = [request.searchImages![0]];
    const map = makeMap();
    const wheatPage = "https://museum.example.org/collection/work-456";
    const wheatImage = "https://images.example.org/Claude-Monet-Stacks-of-Wheat.jpg";
    map.root.children![1].citations = [{ id: "citation-2", url: wheatPage }];
    request.pendingMediaSearch = Promise.resolve({
      images: [{ imageUrl: wheatImage, title: "img-4", domain: "images.example.org" }],
      sources: [{ url: wheatPage, title: "Claude Monet - Stacks of Wheat", domain: "museum.example.org", sourceType: "official" }],
      usedXSearch: false, usedImageSearch: true,
    });
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const result = await applyProgressiveMediaEnrichment(undefined, request, map, vi.fn(), new AbortController().signal);
    expect(result.attachedCount).toBe(2);
    expect((result.enrichedMap as TestMap).root.children?.[0].image?.url).toBe(verifiedImage);
    expect((result.enrichedMap as TestMap).root.children?.[1].image?.url).toBe(wheatImage);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not treat a source repeated by background search as independent creator corroboration", async () => {
    const request = makeRequest();
    request.searchImages = [];
    const creatorSource = {
      url: "https://museum.example.org/landscape", title: "Landscape by Claude Monet",
      domain: "museum.example.org", sourceType: "official" as const,
    };
    request.searchResults = [creatorSource];
    request.pendingMediaSearch = Promise.resolve({
      images: [{ imageUrl: "https://images.example.org/claude-monet/water-lilies.jpg", title: "img-6", domain: "images.example.org" }],
      sources: [
        { ...creatorSource, url: `${creatorSource.url}?utm_source=media#image` },
        { url: sourceUrl, title: "History of the Water Lilies cycle", domain: "museum.example.org", sourceType: "official" },
      ],
      usedXSearch: false, usedImageSearch: true,
    });
    const map = makeMap();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const result = await applyProgressiveMediaEnrichment(undefined, request, map, vi.fn(), new AbortController().signal);
    expect(result.attachedCount).toBe(0);
    expect(result.enrichedMap).toBe(map);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps the first patch immutable when semantic matching later assigns a second image", async () => {
    const patches: TestMap[] = [];
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      choices: [{ message: { content: JSON.stringify({ assignments: [{ path: "0-1", imageIndex: 0 }] }) } }],
    })));
    const emit: StreamEmit = (event, data) => {
      if (event === "map_patch") patches.push((data as { partial: TestMap }).partial);
    };
    const result = await applyProgressiveMediaEnrichment(
      matcherEnv("progressive-snapshots"), makeRequest(), makeMap(), emit, new AbortController().signal,
    );
    expect(result.attachedCount).toBe(2);
    expect(patches).toHaveLength(2);
    expect(patches[0].root.children?.[0].image?.url).toBe(verifiedImage);
    expect(patches[0].root.children?.[1].image).toBeUndefined();
    expect(patches[1].root.children?.[0].image?.url).toBe(verifiedImage);
    expect(patches[1].root.children?.[1].image?.url).toBe(unmatchedImage);
    expect(patches[0]).not.toBe(patches[1]);
  });

  it("fills empty nodes alongside an existing image and does nothing on a second pass", async () => {
    const original = makeMap();
    const manualImage = { url: "https://images.example.org/manual-artwork.jpg", alt: "My chosen image" };
    original.root.children![1].image = manualImage;
    const request = makeRequest();
    request.searchImages = [request.searchImages![0], { imageUrl: manualImage.url, domain: "images.example.org" }];
    const fetch = vi.fn(async () => emptyMatcherResponse());
    vi.stubGlobal("fetch", fetch);
    const emit = vi.fn<StreamEmit>();
    const first = await applyProgressiveMediaEnrichment(matcherEnv("progressive-existing"), request, original, emit, new AbortController().signal);
    const secondEmit = vi.fn<StreamEmit>();
    const second = await applyProgressiveMediaEnrichment(matcherEnv("progressive-existing"), request, first.enrichedMap, secondEmit, new AbortController().signal);

    expect(first.attachedCount).toBe(1);
    expect((first.enrichedMap as TestMap).root.children?.[1].image).toEqual(manualImage);
    expect(second.attachedCount).toBe(0);
    expect(second.enrichedMap).toBe(first.enrichedMap);
    expect(secondEmit.mock.calls.some(([event]) => event === "map_patch")).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
    expect(secondEmit).toHaveBeenLastCalledWith("step", expect.objectContaining({
      count: 2, title: "Found 2 images · assigned 2 · pending 0",
    }));
  });

  it.each(["source URL", "catalogue UUID"])("reserves %s evidence for its occupied node instead of sending it to the matcher for another node", async (kind) => {
    const map = makeMap();
    const manualImage = { url: "https://images.example.org/manual-selected.jpg", alt: "My chosen image" };
    map.root.children![0].image = manualImage;
    const request = makeRequest();
    if (kind === "catalogue UUID") {
      map.root.children![0].title = "《撑阳伞的女人》";
      map.root.children![0].citations = [{ id: "citation-1", url: "https://www.nga.gov/artworks/61379-woman-parasol-madame-monet-and-her-son" }];
      request.searchImages![0] = {
        imageUrl: "https://api.nga.gov/iiif/99758d9d-c10b-4d02-a198-7e49afb1f3a6/full/!800,800/0/default.jpg",
        title: "img-2", domain: "api.nga.gov",
      };
    }
    const matcherImages: { imageUrlHint: string }[][] = [];
    const fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { messages: { content: string }[] };
      matcherImages.push(JSON.parse(body.messages[1].content).images);
      return emptyMatcherResponse();
    });
    vi.stubGlobal("fetch", fetch);
    const emit = vi.fn<StreamEmit>();
    const result = await applyProgressiveMediaEnrichment(
      matcherEnv("progressive-occupied"), request, map, emit, new AbortController().signal,
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(matcherImages[0]).toHaveLength(1);
    expect(matcherImages[0][0].imageUrlHint).toContain("unknown");
    expect(result.attachedCount).toBe(0);
    expect(result.enrichedMap).toBe(map);
    expect(map.root.children![0].image).toEqual(manualImage);
    expect(emit).toHaveBeenLastCalledWith("step", expect.objectContaining({
      count: 0, title: "Found 2 images · assigned 0 · pending 2",
    }));
  });

  it("propagates user cancellation while matching after publishing the earlier evidence", async () => {
    const controller = new AbortController();
    const cancellation = new DOMException("User cancelled", "AbortError");
    const emit = vi.fn<StreamEmit>();
    vi.stubGlobal("fetch", vi.fn(() => {
      controller.abort(cancellation);
      return new Promise<Response>(() => { /* An upstream may ignore cancellation. */ });
    }));
    await expect(applyProgressiveMediaEnrichment(
      matcherEnv("progressive-cancel"), makeRequest(), makeMap(), emit, controller.signal,
    )).rejects.toBe(cancellation);
    expect(emit.mock.calls.filter(([event]) => event === "map_patch")).toHaveLength(1);
    expect(emit.mock.calls.some(([event, data]) => event === "step" && (data as { status?: string }).status === "done")).toBe(false);
  });

  it("emits no new map changes for a request that was already cancelled", async () => {
    const controller = new AbortController();
    const cancellation = new DOMException("User cancelled", "AbortError");
    controller.abort(cancellation);
    const emit = vi.fn<StreamEmit>();
    await expect(applyProgressiveMediaEnrichment(
      matcherEnv("progressive-already-cancelled"), makeRequest(), makeMap(), emit, controller.signal,
    )).rejects.toBe(cancellation);
    expect(emit).not.toHaveBeenCalled();
  });

  it("respects a successful semantic no-match instead of forcing a weak lexical overlap", async () => {
    const request = makeRequest();
    request.searchImages = [{
      imageUrl: "https://images.example.org/claude-monet-portrait.jpg",
      title: "Claude Monet portrait", domain: "images.example.org",
    }];
    const map: TestMap = { title: "Artists", root: { title: "Artists", children: [{ title: "Claude Monet paintings" }] } };
    const fetch = vi.fn(async () => emptyMatcherResponse());
    vi.stubGlobal("fetch", fetch);
    const result = await applyProgressiveMediaEnrichment(
      matcherEnv("progressive-empty"), request, map, vi.fn(), new AbortController().signal,
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(result.attachedCount).toBe(0);
    expect(result.enrichedMap).toBe(map);
  });

  it("does not assign an ambiguous source-page match to an arbitrary sibling when the model is unavailable", async () => {
    const map = makeMap();
    map.root.children![1].citations = [{ id: "citation-2", url: sourceUrl }];
    const request = makeRequest();
    request.searchImages = [request.searchImages![0]];
    const result = await applyProgressiveMediaEnrichment(undefined, request, map, vi.fn(), new AbortController().signal);
    expect(result.attachedCount).toBe(0);
    expect(result.enrichedMap).toBe(map);
  });

  it.each(["root", "sibling"])("reserves citation evidence before a highly overlapping %s title can consume the image", async (target) => {
    const map = makeMap();
    const overlappingTitle = "Water Lilies Claude Monet Impressionist Painting";
    if (target === "root") map.root.title = overlappingTitle;
    else map.root.children![1].title = overlappingTitle;
    const request = makeRequest();
    request.searchImages![0].title = overlappingTitle;
    const timeline: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async () => {
      timeline.push("matcher");
      return emptyMatcherResponse();
    }));
    const emit: StreamEmit = (event) => { if (event === "map_patch") timeline.push("patch"); };
    const result = await applyProgressiveMediaEnrichment(
      matcherEnv("progressive-root-overlap"), request, map, emit, new AbortController().signal,
    );
    expect(timeline).toEqual(["patch", "matcher"]);
    expect((result.enrichedMap as TestMap).root.children?.[0].image?.url).toBe(verifiedImage);
    expect((result.enrichedMap as TestMap).root.image).toBeUndefined();
  });
});

describe("chat image matching relevance", () => {
  const palaceOutline = {
    id: "root",
    title: "北京故宫：从紫禁城到博物院",
    children: [
      { id: "n-taihe", title: "太和殿与中轴线" },
      { id: "n-clock", title: "钟表馆与珍宝馆" },
      { id: "n-museum", title: "故宫博物院历史" },
    ],
  };

  it("never falls back to unrelated images[0] in pickBestMatchingImageForTarget when score is 0", () => {
    const unrelated = [
      {
        imageUrl: "https://upload.wikimedia.org/wikipedia/commons/e/e6/Fallingwater_-_Frank_Lloyd_Wright.jpg",
        sourceUrl: "https://en.wikipedia.org/wiki/Fallingwater",
        title: "Fallingwater architecture",
        domain: "upload.wikimedia.org",
      },
      {
        imageUrl: "https://upload.wikimedia.org/wikipedia/commons/e/ea/Van_Gogh_-_Starry_Night.jpg",
        sourceUrl: "https://en.wikipedia.org/wiki/The_Starry_Night",
        title: "The Starry Night",
        domain: "upload.wikimedia.org",
      },
    ];
    expect(
      pickBestMatchingImageForTarget(unrelated, "北京故宫：从紫禁城到博物院", "添加三张图片"),
    ).toBeUndefined();
  });

  it("emits zero setImage ops when pending chat media returns unrelated images even with semantic matcher", async () => {
    const unrelated = [
      {
        imageUrl: "https://upload.wikimedia.org/wikipedia/commons/e/e6/Fallingwater_-_Frank_Lloyd_Wright.jpg",
        sourceUrl: "https://en.wikipedia.org/wiki/Fallingwater",
        title: "Fallingwater architecture",
        domain: "upload.wikimedia.org",
      },
      {
        imageUrl: "https://upload.wikimedia.org/wikipedia/commons/e/ea/Van_Gogh_-_Starry_Night.jpg",
        sourceUrl: "https://en.wikipedia.org/wiki/The_Starry_Night",
        title: "The Starry Night",
        domain: "upload.wikimedia.org",
      },
    ];
    const fetch = vi.fn(async () => emptyMatcherResponse());
    vi.stubGlobal("fetch", fetch);

    const ops = await resolveLateChatMediaOps(
      matcherEnv("chat-unrelated"),
      {
        prompt: "添加三张图片",
        targetTopicId: "root",
        chatMode: "media_request",
        context: { outline: palaceOutline },
      },
      unrelated,
      new AbortController().signal,
    );

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(ops).toEqual([]);
  });

  it("attaches a lexically matching image for a chat media request without invoking the semantic matcher when one image is requested", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const taiheImage = "https://images.example.org/palace/taihe-hall.jpg";

    const ops = await resolveLateChatMediaOps(
      matcherEnv("chat-lexical"),
      {
        prompt: "给太和殿配一张图",
        targetTopicId: "n-taihe",
        chatMode: "media_request",
        context: { outline: palaceOutline },
      },
      [
        {
          imageUrl: "https://upload.wikimedia.org/wikipedia/commons/e/e6/Fallingwater.jpg",
          title: "Fallingwater architecture",
          domain: "upload.wikimedia.org",
        },
        {
          imageUrl: taiheImage,
          sourceUrl: "https://www.dpm.org.cn/explore/building/236462.html",
          title: "北京故宫太和殿外景",
          domain: "images.example.org",
        },
      ],
      new AbortController().signal,
    );

    expect(fetch).not.toHaveBeenCalled();
    expect(ops).toEqual([
      {
        kind: "setImage",
        targetTopicId: "n-taihe",
        image: {
          url: taiheImage,
          sourceUrl: "https://www.dpm.org.cn/explore/building/236462.html",
          alt: "北京故宫太和殿外景",
          pos: "top",
        },
      },
    ]);
  });

  it("matches cross-language English Forbidden City photos to Chinese map nodes via semantic matcher while ignoring off-topic images", async () => {
    const forbiddenCityUrl = "https://upload.wikimedia.org/wikipedia/commons/a/a7/Forbidden_City_Beijing_Shenwumen_Gate.jpg";
    const supremeHarmonyUrl = "https://upload.wikimedia.org/wikipedia/commons/8/84/Hall_of_Supreme_Harmony_Forbidden_City.jpg";
    const fallingwaterUrl = "https://upload.wikimedia.org/wikipedia/commons/e/e6/Fallingwater.jpg";

    const fetch = vi.fn(async () =>
      Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                assignments: [
                  { path: "0", imageIndex: 0, alt: "北京故宫全景" },
                  { path: "0-0", imageIndex: 1, alt: "太和殿" },
                ],
              }),
            },
          },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetch);

    const ops = await resolveLateChatMediaOps(
      matcherEnv("chat-cross-language"),
      {
        prompt: "添加三张图片",
        targetTopicId: "root",
        chatMode: "media_request",
        context: { outline: palaceOutline },
      },
      [
        {
          imageUrl: forbiddenCityUrl,
          sourceUrl: "https://en.wikipedia.org/wiki/Forbidden_City",
          title: "Forbidden City Beijing",
          domain: "upload.wikimedia.org",
        },
        {
          imageUrl: supremeHarmonyUrl,
          sourceUrl: "https://en.wikipedia.org/wiki/Hall_of_Supreme_Harmony",
          title: "Hall of Supreme Harmony",
          domain: "upload.wikimedia.org",
        },
        {
          imageUrl: fallingwaterUrl,
          sourceUrl: "https://en.wikipedia.org/wiki/Fallingwater",
          title: "Fallingwater architecture",
          domain: "upload.wikimedia.org",
        },
      ],
      new AbortController().signal,
    );

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(ops).toEqual([
      {
        kind: "setImage",
        targetTopicId: "root",
        image: {
          url: forbiddenCityUrl,
          sourceUrl: "https://en.wikipedia.org/wiki/Forbidden_City",
          alt: "北京故宫全景",
          pos: "top",
        },
      },
      {
        kind: "setImage",
        targetTopicId: "n-taihe",
        image: {
          url: supremeHarmonyUrl,
          sourceUrl: "https://en.wikipedia.org/wiki/Hall_of_Supreme_Harmony",
          alt: "太和殿",
          pos: "top",
        },
      },
    ]);
  });

  it("guides chat turns with verified images to emit multiple setImage ops only for accurately matching nodes", () => {
    const prompt = buildSystemPrompt({
      tier: "pro",
      intent: "chat",
      prompt: "添加三张图片",
      targetTopicId: "root",
      searchResults: [],
      searchImages: [
        {
          imageUrl: "https://upload.wikimedia.org/wikipedia/commons/a/a7/Forbidden_City_Beijing.jpg",
          title: "Forbidden City Beijing",
          domain: "upload.wikimedia.org",
        },
      ],
    });
    expect(prompt).toContain("multiple `setImage` ops");
    expect(prompt).toContain("omit any off-topic image rather than forcing it");
  });
});
