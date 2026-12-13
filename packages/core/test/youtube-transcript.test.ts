import { describe, expect, it } from "vitest";
import {
  buildYouTubeEmbedUrl,
  buildYouTubeWatchUrl,
  formatVideoTimestamp,
  parseTranscriptPassages,
  parseYouTubeTimeParam,
  parseYouTubeUrl,
} from "../src/index.js";

describe("YouTube URL canonicalizer & transcript timestamp parser", () => {
  it("accepts all documented HTTPS YouTube URL variants and reconstructs canonical watch/nocookie embed URLs", () => {
    expect(parseYouTubeUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1h2m3s")).toEqual({
      videoId: "dQw4w9WgXcQ",
      startSeconds: 3723,
      watchUrl: "https://youtu.be/dQw4w9WgXcQ?t=3723",
      embedUrl: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=3723",
      formattedTime: "1:02:03",
    });
    expect(parseYouTubeUrl("https://youtu.be/abcDEF_12-9?t=754")).toMatchObject({
      videoId: "abcDEF_12-9",
      startSeconds: 754,
      watchUrl: "https://youtu.be/abcDEF_12-9?t=754",
      embedUrl: "https://www.youtube-nocookie.com/embed/abcDEF_12-9?start=754",
      formattedTime: "12:34",
    });
    expect(parseYouTubeUrl("https://m.youtube.com/shorts/abcDEF_12-9")).toMatchObject({
      videoId: "abcDEF_12-9",
      startSeconds: 0,
      embedUrl: "https://www.youtube-nocookie.com/embed/abcDEF_12-9",
    });
    expect(parseYouTubeUrl("https://music.youtube.com/live/abcDEF_12-9?start=90")).toMatchObject({
      videoId: "abcDEF_12-9",
      startSeconds: 90,
      formattedTime: "1:30",
    });
    expect(parseYouTubeUrl("https://www.youtube-nocookie.com/embed/abcDEF_12-9?start=12")).toMatchObject({
      videoId: "abcDEF_12-9",
      startSeconds: 12,
    });
  });

  it("rejects non-HTTPS URLs, unknown hosts, malformed video IDs, and out-of-range timestamps", () => {
    expect(parseYouTubeUrl("http://youtu.be/dQw4w9WgXcQ")).toBeNull();
    expect(parseYouTubeUrl("https://evil-youtube.com/watch?v=dQw4w9WgXcQ")).toBeNull();
    expect(parseYouTubeUrl("https://youtube.com/watch?v=shortId")).toBeNull();
    expect(parseYouTubeUrl("https://youtube.com/watch?v=bad$char!12")).toBeNull();
    expect(parseYouTubeUrl("https://youtu.be/dQw4w9WgXcQ?t=999999")).toBeNull();
    expect(parseYouTubeUrl("https://youtu.be/dQw4w9WgXcQ?t=-5")).toBeNull();
    expect(parseYouTubeTimeParam("86401")).toBeNull();
    expect(parseYouTubeTimeParam("86400")).toBe(86400);
    expect(formatVideoTimestamp(754)).toBe("12:34");
    expect(() => buildYouTubeWatchUrl("invalid")).toThrow();
    expect(() => buildYouTubeEmbedUrl("invalid")).toThrow();
  });

  it("parses SRT, WebVTT, standalone `0:00`, and inline `00:12:34 Text` transcripts and preserves distinct video identity at identical timestamps", () => {
    const srt = [
      "1",
      "00:12:34,120 --> 00:12:39,500",
      "First speaker attributes drop-off",
      "to the blank canvas screen.",
      "",
      "2",
      "00:15:00,000 --> 00:15:05,000",
      "Run a 5-user onboarding observation next week.",
    ].join("\n");

    const videoA = parseTranscriptPassages(srt, { videoUrl: "https://youtu.be/VideoAAA111" });
    const videoB = parseTranscriptPassages(
      "WEBVTT\n\n00:12:34.000 --> 00:12:40.000\nSecond speaker says the Save button is hard to find.\n",
      { videoUrl: "https://www.youtube.com/watch?v=VideoBBB222" },
    );

    expect(videoA.format).toBe("srt");
    expect(videoA.passages[0]).toMatchObject({
      startSeconds: 754,
      locator: "12:34",
      sourceKind: "web",
      url: "https://youtu.be/VideoAAA111?t=754",
      quote: "First speaker attributes drop-off to the blank canvas screen.",
    });

    expect(videoB.format).toBe("vtt");
    expect(videoB.passages[0]).toMatchObject({
      startSeconds: 754,
      locator: "12:34",
      sourceKind: "web",
      url: "https://youtu.be/VideoBBB222?t=754",
    });
    // Two distinct videos sharing timestamp `12:34` produce distinct canonical URLs!
    expect(videoA.passages[0].url).not.toBe(videoB.passages[0].url);

    // Standalone transcript without videoUrl stays sourceKind: "text" with no URL
    const plainTs = parseTranscriptPassages("0:00\nIntro note\n00:12:34 Key finding from interview");
    expect(plainTs.format).toBe("timestamped-text");
    expect(plainTs.passages).toEqual([
      expect.objectContaining({ startSeconds: 0, locator: "0:00", quote: "Intro note", sourceKind: "text" }),
      expect.objectContaining({ startSeconds: 754, locator: "12:34", quote: "Key finding from interview", sourceKind: "text" }),
    ]);
    expect(plainTs.passages[0].url).toBeUndefined();
  });
});
