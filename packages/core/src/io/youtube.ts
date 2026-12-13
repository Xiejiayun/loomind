/**
 * Strict HTTPS YouTube URL parser, canonicalizer, and SRT/VTT/plain transcript passage parser.
 *
 * Security & contract boundaries:
 * - Only accepts explicit HTTPS YouTube domains (`youtube.com`, `www.youtube.com`,
 *   `m.youtube.com`, `music.youtube.com`, `youtu.be`, `www.youtube-nocookie.com`).
 * - Video IDs must strictly match `^[A-Za-z0-9_-]{11}$`.
 * - Timestamps (`t` or `start`) accept integer seconds or `1h2m3s` notation clamped to `0..86400`.
 * - All watch and embed URLs are reconstructed purely from validated `videoId` and `startSeconds`.
 * - Transcript passages bind `sourceKind: "web"` with `https://youtu.be/<id>?t=<sec>` when
 *   paired with a valid YouTube URL, or `sourceKind: "text"` when standalone.
 */

export const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
export const YOUTUBE_MAX_START_SECONDS = 86_400;

const ALLOWED_STANDARD_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
]);

export interface ParsedYouTubeUrl {
  videoId: string;
  startSeconds: number;
  watchUrl: string;
  embedUrl: string;
  formattedTime?: string;
}

export interface ParsedTranscriptPassage {
  index: number;
  startSeconds: number;
  endSeconds?: number;
  locator: string;
  quote: string;
  sourceKind: "web" | "text";
  url?: string;
}

export interface TranscriptParseResult {
  format: "srt" | "vtt" | "timestamped-text" | "plain-text";
  video?: ParsedYouTubeUrl;
  passages: ParsedTranscriptPassage[];
  warnings: string[];
}

export function formatVideoTimestamp(seconds: number): string {
  const s = Math.max(0, Math.min(YOUTUBE_MAX_START_SECONDS, Math.floor(seconds)));
  const hours = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function parseYouTubeTimeParam(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const secs = Number(trimmed);
    return Number.isSafeInteger(secs) && secs >= 0 && secs <= YOUTUBE_MAX_START_SECONDS ? secs : null;
  }
  const hms = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/i.exec(trimmed);
  if (!hms || (!hms[1] && !hms[2] && !hms[3])) return null;
  const hours = hms[1] ? Number(hms[1]) : 0;
  const mins = hms[2] ? Number(hms[2]) : 0;
  const secs = hms[3] ? Number(hms[3]) : 0;
  const total = hours * 3600 + mins * 60 + secs;
  return Number.isSafeInteger(total) && total >= 0 && total <= YOUTUBE_MAX_START_SECONDS ? total : null;
}

export function buildYouTubeWatchUrl(videoId: string, startSeconds = 0): string {
  if (!YOUTUBE_VIDEO_ID_RE.test(videoId)) {
    throw new Error("Invalid YouTube video ID");
  }
  const sec = Math.max(0, Math.min(YOUTUBE_MAX_START_SECONDS, Math.floor(startSeconds)));
  return sec > 0 ? `https://youtu.be/${videoId}?t=${sec}` : `https://youtu.be/${videoId}`;
}

export function buildYouTubeEmbedUrl(videoId: string, startSeconds = 0): string {
  if (!YOUTUBE_VIDEO_ID_RE.test(videoId)) {
    throw new Error("Invalid YouTube video ID");
  }
  const sec = Math.max(0, Math.min(YOUTUBE_MAX_START_SECONDS, Math.floor(startSeconds)));
  return sec > 0
    ? `https://www.youtube-nocookie.com/embed/${videoId}?start=${sec}`
    : `https://www.youtube-nocookie.com/embed/${videoId}`;
}

/**
 * Strictly parses an HTTPS YouTube URL and reconstructs canonical watch + nocookie embed URLs.
 * Returns `null` for non-HTTPS, unknown hosts, invalid IDs, or out-of-range timestamps.
 */
export function parseYouTubeUrl(rawUrl: string | null | undefined): ParsedYouTubeUrl | null {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;

  const host = parsed.hostname.toLowerCase();
  const segments = parsed.pathname.split("/").filter(Boolean);
  let videoId: string | null = null;

  if (host === "youtu.be") {
    if (segments.length === 1) {
      videoId = segments[0];
    }
  } else if (host === "www.youtube-nocookie.com") {
    if (segments.length === 2 && segments[0] === "embed") {
      videoId = segments[1];
    }
  } else if (ALLOWED_STANDARD_HOSTS.has(host)) {
    if (segments.length === 1 && segments[0] === "watch") {
      videoId = parsed.searchParams.get("v");
    } else if (
      segments.length === 2 &&
      (segments[0] === "shorts" || segments[0] === "live" || segments[0] === "embed")
    ) {
      videoId = segments[1];
    }
  }

  if (!videoId || !YOUTUBE_VIDEO_ID_RE.test(videoId)) return null;

  const rawTime = parsed.searchParams.get("t") ?? parsed.searchParams.get("start");
  let startSeconds = 0;
  if (rawTime !== null) {
    const parsedTime = parseYouTubeTimeParam(rawTime);
    if (parsedTime === null) return null;
    startSeconds = parsedTime;
  }

  return {
    videoId,
    startSeconds,
    watchUrl: buildYouTubeWatchUrl(videoId, startSeconds),
    embedUrl: buildYouTubeEmbedUrl(videoId, startSeconds),
    ...(startSeconds > 0 ? { formattedTime: formatVideoTimestamp(startSeconds) } : {}),
  };
}

function parseClockTimestamp(raw: string): number | null {
  const clean = raw.trim().replace(",", ".");
  const match = /^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:\.\d{1,3})?$/.exec(clean);
  if (!match) return null;
  const hours = match[1] ? Number(match[1]) : 0;
  const mins = Number(match[2]);
  const secs = Number(match[3]);
  if (mins >= 60 || secs >= 60) return null;
  const total = hours * 3600 + mins * 60 + secs;
  return total >= 0 && total <= YOUTUBE_MAX_START_SECONDS ? total : null;
}

function cleanCaptionText(lines: string[]): string {
  return lines
    .map((line) =>
      line
        .replace(/<\/?(?:c|i|b|u|v|ruby|rt|lang|font)[^>]*>/gi, "")
        .replace(/<\d{1,2}:\d{2}(?::\d{2})?\.\d{3}>/g, "")
        .trim(),
    )
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function splitChunkWithinBudget(text: string, maxChars = 800): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.length <= maxChars) return [trimmed];
  const out: string[] = [];
  let remaining = trimmed;
  while (remaining.length > maxChars) {
    let end = maxChars;
    if (/[\uD800-\uDBFF]/.test(remaining[end - 1])) end -= 1;
    out.push(remaining.slice(0, end).trimEnd());
    remaining = remaining.slice(end).trimStart();
  }
  if (remaining) out.push(remaining);
  return out;
}

/**
 * Parses SRT, WebVTT, YouTube-style timestamped transcripts (`0:00` standalone or `00:12:34 Text`),
 * or fallback plain text into ordered candidate passages within the 800-char quote budget.
 * When `videoUrl` is supplied and valid, each passage uses `sourceKind: "web"` and points directly
 * to `https://youtu.be/<videoId>?t=<startSeconds>`.
 */
export function parseTranscriptPassages(
  rawText: string,
  options: { videoUrl?: string; maxQuoteChars?: number } = {},
): TranscriptParseResult {
  const warnings: string[] = [];
  const maxQuoteChars = Math.max(100, Math.min(800, options.maxQuoteChars ?? 800));
  let video: ParsedYouTubeUrl | undefined;

  if (options.videoUrl && options.videoUrl.trim()) {
    const parsedVideo = parseYouTubeUrl(options.videoUrl);
    if (!parsedVideo) {
      warnings.push("Invalid YouTube URL; falling back to standalone timestamped text without video links.");
    } else {
      video = parsedVideo;
    }
  }

  const normalized = rawText.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
  if (!normalized) {
    return { format: "plain-text", video, passages: [], warnings };
  }

  const rawLines = normalized.split("\n");
  const isVtt = /^WEBVTT(?:\s|$)/i.test(rawLines[0]?.trim() ?? "");
  const cueRangeRe = /^((?:\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{1,3})(?:\s.*)?$/;

  interface RawCue {
    startSeconds: number;
    endSeconds?: number;
    text: string;
  }

  const cues: RawCue[] = [];
  let detectedFormat: TranscriptParseResult["format"] = "plain-text";

  // 1. Try SRT / WebVTT cue-range parsing first
  if (isVtt || rawLines.some((l) => cueRangeRe.test(l.trim()))) {
    detectedFormat = isVtt ? "vtt" : "srt";
    let i = isVtt ? 1 : 0;
    while (i < rawLines.length) {
      const line = rawLines[i].trim();
      if (!line || /^(?:NOTE|STYLE|REGION)\b/i.test(line)) {
        // Skip VTT metadata blocks until blank line
        if (/^(?:NOTE|STYLE|REGION)\b/i.test(line)) {
          while (i < rawLines.length && rawLines[i].trim()) i += 1;
        }
        i += 1;
        continue;
      }
      const match = cueRangeRe.exec(line);
      if (match) {
        const start = parseClockTimestamp(match[1]);
        const end = parseClockTimestamp(match[2]);
        i += 1;
        const bodyLines: string[] = [];
        while (i < rawLines.length && rawLines[i].trim() !== "") {
          bodyLines.push(rawLines[i]);
          i += 1;
        }
        const quote = cleanCaptionText(bodyLines);
        if (start !== null && quote) {
          cues.push({ startSeconds: start, ...(end !== null ? { endSeconds: end } : {}), text: quote });
        }
        continue;
      }
      i += 1;
    }
  }

  // 2. Try standalone timestamp (`0:00`) or inline leading timestamp (`00:12:34 Text`)
  if (cues.length === 0) {
    const standaloneRe = /^\[?((?:\d{1,2}:)?\d{1,2}:\d{2})\]?$/;
    const leadingRe = /^\[?((?:\d{1,2}:)?\d{1,2}:\d{2})\]?(?:\s+[-–—:]?\s*|\s*-\s+)(.+)$/;
    const hasTimestamps = rawLines.some((l) => {
      const tr = l.trim();
      return standaloneRe.test(tr) || leadingRe.test(tr);
    });

    if (hasTimestamps) {
      detectedFormat = "timestamped-text";
      let currentStart: number | null = null;
      let currentLines: string[] = [];

      const flush = () => {
        if (currentStart !== null) {
          const text = cleanCaptionText(currentLines);
          if (text) cues.push({ startSeconds: currentStart, text });
        }
        currentLines = [];
      };

      for (const rawLine of rawLines) {
        const trimmed = rawLine.trim();
        if (!trimmed) continue;
        const stand = standaloneRe.exec(trimmed);
        if (stand) {
          const sec = parseClockTimestamp(stand[1]);
          if (sec !== null) {
            flush();
            currentStart = sec;
            continue;
          }
        }
        const lead = leadingRe.exec(trimmed);
        if (lead) {
          const sec = parseClockTimestamp(lead[1]);
          if (sec !== null) {
            flush();
            currentStart = sec;
            currentLines.push(lead[2]);
            continue;
          }
        }
        if (currentStart !== null) {
          currentLines.push(trimmed);
        }
      }
      flush();
    }
  }

  // 3. Emit ordered passages (splitting oversized cues along budget boundary while preserving startSeconds)
  const passages: ParsedTranscriptPassage[] = [];
  if (cues.length > 0) {
    let idx = 0;
    for (const cue of cues) {
      const chunks = splitChunkWithinBudget(cue.text, maxQuoteChars);
      for (let part = 0; part < chunks.length; part += 1) {
        idx += 1;
        const tsLabel = formatVideoTimestamp(cue.startSeconds);
        const locator = chunks.length > 1 ? `${tsLabel} (${part + 1}/${chunks.length})` : tsLabel;
        passages.push({
          index: idx,
          startSeconds: cue.startSeconds,
          ...(cue.endSeconds !== undefined ? { endSeconds: cue.endSeconds } : {}),
          locator,
          quote: chunks[part],
          sourceKind: video ? "web" : "text",
          ...(video ? { url: buildYouTubeWatchUrl(video.videoId, cue.startSeconds) } : {}),
        });
      }
    }
    return { format: detectedFormat, video, passages, warnings };
  }

  // 4. Plain-text fallback if no timestamps were detected
  let idx = 0;
  for (const para of normalized.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)) {
    for (const chunk of splitChunkWithinBudget(para, maxQuoteChars)) {
      idx += 1;
      passages.push({
        index: idx,
        startSeconds: video?.startSeconds ?? 0,
        locator: `§${idx}`,
        quote: chunk,
        sourceKind: video ? "web" : "text",
        ...(video ? { url: video.watchUrl } : {}),
      });
    }
  }
  return { format: "plain-text", video, passages, warnings };
}
