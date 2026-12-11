import { afterEach, describe, expect, it, vi } from "vitest";
import { handleAssetProxy } from "../worker/asset-proxy.js";

const target = "https://images.example.org/claude-monet/water-lilies.jpg";
const request = () => new Request(`https://loomind.test/api/assets/proxy?url=${encodeURIComponent(target)}`, {
  headers: { "Sec-Fetch-Site": "same-origin" },
});
// A one-pixel JPEG, so byte preservation is checked with a real image payload.
const jpegBytes = Uint8Array.from(atob("/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD896KKK/1TPhz/2Q=="), (char) => char.charCodeAt(0));

afterEach(() => vi.unstubAllGlobals());

describe("asset proxy JPEG MIME compatibility", () => {
  it.each(["image/jpg", "Image/JPG; charset=binary", "image/jpeg"])("returns canonical JPEG MIME and unchanged bytes for %s", async (contentType) => {
    const fetcher = vi.fn(async () => new Response(jpegBytes, { headers: { "Content-Type": contentType } }));
    vi.stubGlobal("fetch", fetcher);

    const response = await handleAssetProxy(request(), "asset-proxy-user");

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("image/jpeg");
    expect(response.headers.get("Content-Length")).toBe(String(jpegBytes.byteLength));
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("Cache-Control")).toBe("private, max-age=300");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(jpegBytes);
    expect(fetcher).toHaveBeenCalledWith(target, expect.objectContaining({ method: "GET", redirect: "manual" }));
  });

  it.each(["text/html", "image/jpgx", "image/pjpeg", "image/svg+xml"])("still rejects explicit %s responses even at a .jpg URL", async (contentType) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>Not an image</html>", { headers: { "Content-Type": contentType } })));

    await expect(handleAssetProxy(request(), "asset-proxy-user")).rejects.toMatchObject({ status: 415 });
  });

  it("still rejects empty responses with the JPEG alias", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { headers: { "Content-Type": "image/jpg" } })));

    await expect(handleAssetProxy(request(), "asset-proxy-user")).rejects.toMatchObject({ status: 413 });
  });

  it("still enforces the declared size limit with the JPEG alias", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(jpegBytes, { headers: {
      "Content-Type": "image/jpg",
      "Content-Length": String(5 * 1024 * 1024 + 1),
    } })));

    await expect(handleAssetProxy(request(), "asset-proxy-user")).rejects.toMatchObject({ status: 413 });
  });

  it("still enforces the streamed size limit when the JPEG alias response has no content length", async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(5 * 1024 * 1024));
        controller.enqueue(new Uint8Array(1));
      },
      cancel,
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(stream, { headers: { "Content-Type": "image/jpg" } })));

    await expect(handleAssetProxy(request(), "asset-proxy-user")).rejects.toMatchObject({ status: 413 });
    expect(cancel).toHaveBeenCalledOnce();
  });
});
