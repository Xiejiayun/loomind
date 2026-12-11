import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDocument, createSheet, createTopic, LocalImmerSyncAdapter } from "@loomind/core";
import { LoroSyncAdapter } from "@loomind/core/loro";
import { buildExternalImageAttachment, executeRemoteAiStream, type AiStreamEvent } from "@loomind/ai";
import { persistAiImages, prepareAiImage } from "../src/chrome/ai-image-persistence.js";
import { processImageFileForTopic } from "../src/canvas/image-utils.js";

vi.mock("../src/canvas/image-utils.js", () => ({ processImageFileForTopic: vi.fn() }));

const url = "https://museum.example/artwork.jpg";
const attachment = buildExternalImageAttachment({ url, sourceUrl: "https://museum.example/artwork/123", alt: "Artwork" })!;
const decoded = { ok: true as const, displayWidth: 140, displayHeight: 140, assetWidth: 400, assetHeight: 400,
  mimeType: "image/png" as const, dataBase64: "cGljdHVyZQ==", sha256: "abc123" };

function adapterWithImage() {
  const adapter = new LocalImmerSyncAdapter(createDocument([createSheet("sheet", "Art", createTopic("root", "Art"))]));
  adapter.applyCommand({ type: "topic/setImage", sheetId: "sheet", topicId: "root", ...attachment }, { coalesceKey: "generation" });
  return adapter;
}

describe("AI image persistence", () => {
  beforeEach(() => {
    vi.mocked(processImageFileForTopic).mockReset().mockResolvedValue(decoded);
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => new Response("picture", { headers: { "content-type": "image/png" } })));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("decodes through the host proxy, preserves attribution, saves inline bytes, and is idempotent", async () => {
    const adapter = adapterWithImage();
    const options = { proxyUrlBuilder: (remote: string) => `/api/assets/proxy?url=${encodeURIComponent(remote)}`,
      commandOptions: { coalesceKey: "generation", coalesceWindowMs: null } };
    const result = await persistAiImages(adapter, "sheet", options);
    expect(result).toMatchObject({ saved: 1, failed: 0 });
    expect(fetch).toHaveBeenCalledWith(`/api/assets/proxy?url=${encodeURIComponent(url)}`, expect.objectContaining({ credentials: "same-origin", redirect: "error" }));
    expect(adapter.getDocument().assets[attachment.asset.resourceId]).toMatchObject({
      ...attachment.asset, dataBase64: decoded.dataBase64, sha256: decoded.sha256, mimeType: "image/png", width: 400, height: 400,
    });
    expect((await persistAiImages(adapter, "sheet", options)).saved).toBe(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    adapter.undo();
    expect(adapter.getDocument().sheets[0].rootTopic.image).toBeUndefined();
  });

  it("reports corrupt data and can retry without deleting the current image", async () => {
    const adapter = adapterWithImage();
    vi.mocked(processImageFileForTopic).mockResolvedValueOnce({ ok: false, error: "IMAGE_DECODE_FAILED" });
    expect(await persistAiImages(adapter, "sheet")).toMatchObject({ saved: 0, failed: 1 });
    expect(adapter.getDocument().assets[attachment.asset.resourceId]).toEqual(attachment.asset);
    expect(await persistAiImages(adapter, "sheet")).toMatchObject({ saved: 1, failed: 0 });
  });

  it("normalizes the image/jpg alias before decoding direct SDK downloads", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response("jpeg fixture bytes", { headers: { "content-type": "Image/JPG; charset=binary" } }));
    vi.mocked(processImageFileForTopic).mockResolvedValueOnce({ ...decoded, mimeType: "image/jpeg" });
    expect(await prepareAiImage(attachment.asset)).toMatchObject({ ok: true, asset: { mimeType: "image/jpeg" } });
    expect(fetch).toHaveBeenCalledWith(url, expect.objectContaining({ credentials: "omit", redirect: "error" }));
    const [blob, mimeType] = vi.mocked(processImageFileForTopic).mock.calls[0];
    expect(blob.type).toBe("image/jpeg");
    expect(mimeType).toBe("image/jpeg");
    expect(await blob.text()).toBe("jpeg fixture bytes");
  });

  it("still rejects corrupt JPEG bytes advertised with image/jpg", async () => {
    const adapter = adapterWithImage();
    vi.mocked(fetch).mockResolvedValueOnce(new Response("not a JPEG", { headers: { "content-type": "image/jpg" } }));
    vi.mocked(processImageFileForTopic).mockResolvedValueOnce({ ok: false, error: "IMAGE_DECODE_FAILED" });
    expect(await persistAiImages(adapter, "sheet")).toMatchObject({ saved: 0, failed: 1 });
    expect(processImageFileForTopic).toHaveBeenCalledWith(expect.objectContaining({ type: "image/jpeg" }), "image/jpeg");
    expect(adapter.getDocument().assets[attachment.asset.resourceId]).toEqual(attachment.asset);
  });

  it("does not resurrect a deleted image or overwrite an image replaced during download", async () => {
    for (const replace of [false, true]) {
      const adapter = adapterWithImage();
      let finish!: (response: Response) => void;
      vi.mocked(fetch).mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; }));
      const saving = persistAiImages(adapter, "sheet");
      const other = replace ? buildExternalImageAttachment({ url: "https://museum.example/manual.png" })! : null;
      adapter.applyCommand({ type: "topic/setImage", sheetId: "sheet", topicId: "root", image: other?.image, ...(other ? { asset: other.asset } : {}) });
      finish(new Response("picture", { headers: { "content-type": "image/png" } }));
      expect(await saving).toMatchObject({ saved: 0, failed: 0, skipped: 1 });
      expect(adapter.getDocument().sheets[0].rootTopic.image).toEqual(other?.image);
    }
  });

  it("rejects unsafe URLs, unsupported media and oversized downloads before decoding", async () => {
    for (const externalUrl of ["https://127.0.0.1/secret", "https://localhost./secret", "https://2130706433/secret", "https://100.100.100.200/secret"]) {
      expect(await prepareAiImage({ ...attachment.asset, externalUrl })).toEqual({ ok: false, error: "download" });
    }
    expect(fetch).not.toHaveBeenCalled();
    for (const headers of [new Headers({ "content-type": "text/html" }), new Headers({ "content-type": "image/png", "content-length": "6000000" })]) {
      vi.mocked(fetch).mockResolvedValueOnce(new Response("picture", { headers }));
      expect(await prepareAiImage(attachment.asset)).toEqual({ ok: false, error: "download" });
    }
    for (const mime of ["image/pjpeg", "image/jpe", "image/jpgx"]) {
      vi.mocked(fetch).mockResolvedValueOnce(new Response("picture", { headers: { "content-type": mime } }));
      expect(await prepareAiImage(attachment.asset)).toEqual({ ok: false, error: "download" });
    }
    vi.mocked(fetch).mockResolvedValueOnce(new Response(new Uint8Array(5 * 1024 * 1024 + 1), { headers: { "content-type": "image/png" } }));
    expect(await prepareAiImage(attachment.asset)).toEqual({ ok: false, error: "download" });
    expect(processImageFileForTopic).not.toHaveBeenCalled();
  });

  it("allows cancellation during decoding without writing late bytes", async () => {
    const adapter = adapterWithImage();
    const controller = new AbortController();
    let finish!: (result: typeof decoded) => void;
    vi.mocked(processImageFileForTopic).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const saving = persistAiImages(adapter, "sheet", { signal: controller.signal });
    await vi.waitFor(() => expect(processImageFileForTopic).toHaveBeenCalled());
    controller.abort();
    expect(await saving).toMatchObject({ saved: 0, skipped: 1 });
    finish(decoded);
    await Promise.resolve();
    expect(adapter.getDocument().assets[attachment.asset.resourceId].dataBase64).toBe("");
  });

  for (const Adapter of [LocalImmerSyncAdapter, LoroSyncAdapter]) {
    it(`one Undo restores the original map after actual AI generation and image persistence (${Adapter.name})`, async () => {
      const original = createDocument([createSheet("sheet", "Before", createTopic("root", "Before", {
        children: [createTopic("owner-note", "Owner note")],
      }))]);
      const adapter = new Adapter(original);
      const events: AiStreamEvent[] = [
        { event: "step", data: { id: "media-search", phase: "search", status: "done", title: "Found an image", images: [{ imageUrl: url, domain: "museum.example" }] } },
        { event: "map_patch", data: { partial: { root: { title: "Art", children: [{ title: "Artwork", image: { url, pos: "top" } }] } } } },
        { event: "done", data: { summary: "Ready", appliedCount: 1 } },
      ];
      const result = await executeRemoteAiStream({
        adapter, sheetId: "sheet", tier: "pro", intent: "generate_map", prompt: "Draw art", locale: "en",
        transport: { async *stream() { yield* events; } },
        finalizeAppliedImages: async (coalesceKey) => {
          expect(await persistAiImages(adapter, "sheet", { commandOptions: { coalesceKey, coalesceWindowMs: null } })).toMatchObject({ saved: 1, failed: 0 });
          return undefined;
        },
      });
      expect(result.appliedCount).toBeGreaterThan(0);
      expect(Object.values(adapter.getDocument().assets).map((asset) => asset.dataBase64)).toEqual([decoded.dataBase64]);
      adapter.undo();
      expect(adapter.getDocument().sheets[0].rootTopic).toEqual(original.sheets[0].rootTopic);
      expect(adapter.getDocument().assets).toEqual({});
      adapter.redo();
      expect(Object.values(adapter.getDocument().assets).map((asset) => asset.dataBase64)).toEqual([decoded.dataBase64]);
    });
  }
});
