import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createRichText, getTemplate, setLocale } from "@loomind/core";
import { EvidenceDrawer } from "../src/chrome/EvidenceDrawer.js";
import { MindmapEditor } from "../src/MindmapEditor.js";
import { VideoPreviewPlayer, type VideoPreviewTarget } from "../src/chrome/VideoPreviewPlayer.js";

describe("YouTube VideoPreviewPlayer & opt-in editor integration", () => {
  it("renders nothing when target is null (lazy iframe mount) and uses youtube-nocookie + strict-origin-when-cross-origin when active", () => {
    setLocale("en");
    const containerRef = React.createRef<HTMLDivElement>();

    const emptyHtml = renderToStaticMarkup(
      React.createElement(VideoPreviewPlayer, {
        target: null,
        isDark: false,
        containerRef,
        onClose: () => {},
      }),
    );
    expect(emptyHtml).toBe("");

    const target: VideoPreviewTarget = {
      videoId: "dQw4w9WgXcQ",
      startSeconds: 754,
      title: "Customer Interview",
      topicId: "topic-1",
      nonce: 1,
    };
    const activeHtml = renderToStaticMarkup(
      React.createElement(VideoPreviewPlayer, {
        target,
        isDark: false,
        containerRef,
        avoidRightDrawer: true,
        onJumpToTopic: () => {},
        onClose: () => {},
      }),
    );
    expect(activeHtml).toContain("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=754");
    expect(activeHtml).toContain('referrerPolicy="strict-origin-when-cross-origin"');
    expect(activeHtml).toContain("https://youtu.be/dQw4w9WgXcQ?t=754");
    expect(activeHtml).toContain("12:34");
    expect(activeHtml).toContain("Jump to source topic");
    expect(activeHtml).toContain("Collapse &amp; stop playback");
    expect(activeHtml).toContain('data-avoid-right-drawer="true"');
    expect(activeHtml).toContain("right:364px");
  });

  it("shows preview clip button in EvidenceDrawer only when onPlayVideo is provided (SDK default remains external link)", () => {
    setLocale("en");
    const doc = getTemplate("blank-organic").create();
    const topic = doc.sheets[0].rootTopic;
    topic.title = createRichText("Interview Finding");
    topic.provenance = {
      origin: "source",
      citations: [
        {
          id: "c1",
          sourceName: "Interview.srt",
          sourceKind: "web",
          locator: "12:34",
          quote: "Blank screen caused drop-off.",
          url: "https://youtu.be/dQw4w9WgXcQ?t=754",
        },
      ],
    };

    const sdkDefaultHtml = renderToStaticMarkup(
      React.createElement(EvidenceDrawer, {
        topic,
        isDark: false,
        readOnly: true,
        onClose: () => {},
      }),
    );
    expect(sdkDefaultHtml).not.toContain("Preview clip");
    expect(sdkDefaultHtml).toContain("https://youtu.be/dQw4w9WgXcQ?t=754");

    const enabledHtml = renderToStaticMarkup(
      React.createElement(EvidenceDrawer, {
        topic,
        isDark: false,
        readOnly: true,
        onPlayVideo: () => {},
        onClose: () => {},
      }),
    );
    expect(enabledHtml).toContain("Preview clip");
    expect(enabledHtml).toContain("https://youtu.be/dQw4w9WgXcQ?t=754");
  });

  it("keeps enableVideoPreview disabled by default on MindmapEditor and mounts zero iframes on initial render", () => {
    setLocale("en");
    const doc = getTemplate("blank-organic").create();
    doc.sheets[0].rootTopic.href = {
      kind: "url",
      target: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42",
      label: "Watch clip",
    };

    const defaultHtml = renderToStaticMarkup(
      React.createElement(MindmapEditor, { initialDoc: doc, readOnly: true }),
    );
    expect(defaultHtml).not.toContain("<iframe");
    expect(defaultHtml).not.toContain("Preview clip");
    expect(defaultHtml).toContain("https://www.youtube.com/watch?v=dQw4w9WgXcQ&amp;t=42");

    const optInHtml = renderToStaticMarkup(
      React.createElement(MindmapEditor, { initialDoc: doc, readOnly: true, enableVideoPreview: true }),
    );
    // Lazy mount: zero iframes on initial mount even when enableVideoPreview is true
    expect(optInHtml).not.toContain("<iframe");
    expect(optInHtml).toContain("Preview clip");
  });
});
