import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createDocument,
  createSheet,
  createTopic,
  LayoutEngine,
  SUPPORTED_LOCALES,
  type CommandRejection,
  type InlineAsset,
} from "@loomind/core";
import { resolveInlineAssetImageSrc } from "../src/canvas/image-utils.js";
import { createLayoutPreparer } from "../src/canvas/prepared-layout.js";
import { TopicCard } from "../src/canvas/TopicCard.js";
import { EditorErrorBoundary } from "../src/EditorErrorBoundary.js";
import { getEditorMessages } from "../src/i18n.js";
import { resolveSlideImageForPptx } from "../src/pitch/pptx-export.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Track B editor audit hardening", () => {
  it("reuses prepared mindmap geometry when sheet.pitchPlan or sheet.intent changes", () => {
    const doc = createDocument([
      createSheet(
        "s1",
        "Sheet 1",
        createTopic("root", "Root", {
          children: [createTopic("c1", "Child 1"), createTopic("c2", "Child 2")],
        }),
      ),
    ]);
    const engine = new LayoutEngine();
    const spy = vi.spyOn(engine, "prepare");
    const prepare = createLayoutPreparer(engine);

    const first = prepare(doc);
    const withMeta = structuredClone(doc);
    withMeta.sheets[0].pitchPlan = { slides: [{ id: "p1", topicId: "c1" }] };
    withMeta.sheets[0].intent = { goal: "Review Q3 priorities" };

    expect(prepare(withMeta)).toBe(first);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("renders TopicCard externalUrl fallback for R2-offloaded assets when dataBase64 is empty", () => {
    const offloadedAsset: InlineAsset = {
      resourceId: "asset-r2",
      mimeType: "image/webp",
      dataBase64: "",
      externalUrl: "/api/mindmaps/map1/assets/asset-r2",
      width: 320,
      height: 180,
      sha256: "a".repeat(64),
    };
    expect(resolveInlineAssetImageSrc(offloadedAsset)).toBe("/api/mindmaps/map1/assets/asset-r2");
    expect(
      resolveInlineAssetImageSrc({
        mimeType: "image/png",
        dataBase64: "",
        externalUrl: "javascript:alert(1)",
      }),
    ).toBeUndefined();

    const doc = createDocument([
      createSheet(
        "s1",
        "Sheet 1",
        createTopic("root", "Visual Node", {
          image: { resourceId: "asset-r2", width: 200, height: 120, pos: "top" },
        }),
      ),
    ]);
    doc.assets["asset-r2"] = offloadedAsset;
    const layout = new LayoutEngine().compute(doc);
    const node = layout.nodes.get("root")!;

    const html = renderToStaticMarkup(
      React.createElement(TopicCard, {
        topic: doc.sheets[0].rootTopic,
        layoutNode: node,
        selected: false,
        editing: false,
        readOnly: true,
        lodLow: false,
        asset: offloadedAsset,
        onSelect: () => {},
        onStartEdit: () => {},
        onCommitEdit: () => {},
        onCancelEdit: () => {},
        onToggleCollapse: () => {},
        onToggleTask: () => {},
        onStartDrag: () => {},
        onStartResizeWidth: () => {},
        onContextMenu: () => {},
      }),
    );

    expect(html).toContain('src="/api/mindmaps/map1/assets/asset-r2"');
    expect(html).not.toContain("data:image/webp;base64,");
  });

  it("enforces protocol/MIME allowlist, size limit, and timeout in resolveSlideImageForPptx", async () => {
    expect(
      await resolveSlideImageForPptx("data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg=="),
    ).toBeNull();
    expect(await resolveSlideImageForPptx("javascript:alert(1)")).toBeNull();
    expect(await resolveSlideImageForPptx("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=")).toBeNull();

    // Non-image content-type from fetch must be rejected
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("<html>oops</html>", { status: 200, headers: { "content-type": "text/html" } })),
    );
    expect(await resolveSlideImageForPptx("https://cdn.example.com/photo.png")).toBeNull();

    // Oversized asset rejected via maxBytes cap
    const bigBytes = new Uint8Array(2048);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(bigBytes, { status: 200, headers: { "content-type": "image/png" } })),
    );
    expect(await resolveSlideImageForPptx("https://cdn.example.com/big.png", { maxBytes: 512 })).toBeNull();

    // Stalled fetch aborts cleanly on timeout
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
          }),
      ),
    );
    expect(await resolveSlideImageForPptx("https://cdn.example.com/slow.png", { timeoutMs: 25 })).toBeNull();

    // Valid PNG bytes resolve cleanly using chunked base64 encoding
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(pngBytes, { status: 200, headers: { "content-type": "image/png" } })),
    );
    const resolved = await resolveSlideImageForPptx("https://cdn.example.com/ok.png");
    expect(resolved).toMatch(/^data:image\/png;base64,/);
  });

  it("provides localized messages for every CommandRejection code in zh and en", () => {
    const allCodes: CommandRejection["code"][] = [
      "SUMMARY_RANGE_BROKEN",
      "SUMMARY_CANNOT_DETACH",
      "UNSUPPORTED_IMAGE_MIME",
      "INVALID_HREF",
      "BRANCH_LAYOUT_UNSUPPORTED",
      "BRANCH_SET_MISMATCH",
      "BRANCH_RANGE_BROKEN",
      "INVALID_PITCH_DECK",
      "INVALID_COMMAND",
    ];
    for (const locale of SUPPORTED_LOCALES) {
      const messages = getEditorMessages(locale);
      for (const code of allCodes) {
        expect(messages.rejections[code], `${locale}.${code}`).toBeTruthy();
      }
      expect(messages.toolbar.export, `${locale}.toolbar.export`).toBeTruthy();
      expect(messages.structures.mindmap, `${locale}.structures.mindmap`).toBeTruthy();
    }
  });

  it("scopes Tailwind resets and dark variant to .lm-editor-theme and [data-editor-theme='dark']", () => {
    const cssSource = readFileSync(fileURLToPath(new URL("../src/styles.css", import.meta.url)), "utf8");
    expect(cssSource).toContain('@layer theme, base, components, utilities;');
    expect(cssSource.indexOf('@layer theme, base, components, utilities;')).toBeLessThan(
      cssSource.indexOf('@import "tailwindcss/utilities.css"'),
    );
    expect(cssSource).toContain('@custom-variant dark (&:where([data-editor-theme="dark"], [data-editor-theme="dark"] *));');
    expect(cssSource).not.toContain('@import "tailwindcss" source(none);');
    expect(cssSource).toContain(".lm-editor-theme .editor-start-hint");
  });

  it("renders EditorErrorBoundary children cleanly", () => {
    const html = renderToStaticMarkup(
      React.createElement(EditorErrorBoundary, {
        label: "Canvas",
        children: React.createElement("div", null, "OK"),
      }),
    );
    expect(html).toContain("OK");
  });
});
