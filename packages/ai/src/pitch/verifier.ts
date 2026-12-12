import {
  ALL_SLIDE_ARCHETYPES,
  collectPitchSlideSourceTopicIds,
  computeSlideLayout,
  getPresentationTheme,
  getPitchGroundingClaimKey,
  getPitchGroundedTextEntries,
  getPitchTextSurfaceEntries,
  limitPitchGroundingWarnings,
  isSafeExternalAssetUrl,
  optimizeDeckRhythm,
  serializePitchSignalDigest,
  type BulletsSlideBlock,
  type CardsSlideBlock,
  type GroundedText,
  type PitchDeckV2,
  type PitchGroundingWarning,
  type PitchQaItem,
  type PitchSignalDigest,
  type PitchSlideV2,
  type SlideArchetype,
  type SlideBlock,
  type SlideBulletItem,
  type SlideCardItem,
  type SlideSourceRef,
} from "@loomind/core";
import type { AiSourcePassageInput } from "../protocol.js";
import type { PitchWebContextSource } from "./protocol.js";
import { arePitchChartValuesEqual, matchPitchChartSource, type PitchChartSourceMatch } from "./chart-grounding.js";

// ============================================================================
// Stage 3 Deterministic Pitch Grounding & Quality Verifier (@loomind/ai)
// Phase 2 + Wave 2 Hardening:
// - Smart empirical numeric grounding (blocks CJK \b bypass, substring matches,
//   currency scale inflation, word-form stats, while sparing structural ordinals)
// - Full surface coverage: headline, subheadline, bullet leads, card titles,
//   card metrics (including plain numeric metrics), table cells, quadrant axes /
//   labels / items, chart series, quote blocks, speakerNotes, and qaBrief
// - Never re-promotes verifier-demoted `groundingWarning` claims under placeholder caps
// - Strict Phase-1 & Phase-2 archetype gates + automated rhythm optimization
// ============================================================================

export type PitchVerificationIssueCode =
  | "INVALID_SOURCE_REF_PRUNED"
  | "UNGROUNDED_EMPIRICAL_NUMBER"
  | "HEADLINE_EPISTEMIC_DOWNGRADED"
  | "ARCHETYPE_REPAIRED"
  | "quadrant_gate_repaired"
  | "chart_gate_repaired"
  | "quote_gate_repaired"
  | "kpi_gate_repaired"
  | "PLACEHOLDER_CAP_ENFORCED"
  | "DENSITY_OVERFLOW_MOVED";

export interface PitchVerificationIssue {
  code: PitchVerificationIssueCode;
  slideId: string;
  message: string;
  repaired: boolean;
}

export interface PitchGroundingContext {
  validTopicIds: Set<string>;
  validCitationIds: Set<string>;
  validAssetResourceIds: Set<string>;
  verifiedImageUrls?: Set<string>;
  allowedCorpus: string;
  rollupNumbers: Set<string>;
  allowedPlainNumbers: Set<number>;
  rootTopicId: string;
  topicCorpusById: Map<string, string>;
  citationCorpusById: Map<string, string>;
  /** Separate original passages prevent quotes from spanning unrelated sources. */
  quotePassages?: string[];
  quotePassagesByCitationId?: Map<string, string[]>;
}

export interface VerifyPitchOptions {
  /** Source tasks may use map structure as edit context, never as independent evidence. */
  restrictToSelectedSources?: boolean;
  contextNotes?: string;
  sourcePassages?: AiSourcePassageInput[];
  /** Optional web sources returned by Pro gateway search for opt-in web grounding */
  webSources?: PitchWebContextSource[];
  /** Optional synthesized web research brief returned by Pro gateway search */
  researchBrief?: string;
  /** Optional allowlist of verified external image URLs returned by Pro media search */
  verifiedImageUrls?: Iterable<string>;
  /** Optional precomputed grounding context to avoid recomputing across slides */
  groundingContext?: PitchGroundingContext;
  /** Override max placeholders per slide (default: 2) */
  maxPlaceholdersPerSlide?: number;
  /** Override max placeholders per deck (default: 4) */
  maxPlaceholdersPerDeck?: number;
}

export interface NumericGroundingResult {
  grounded: boolean;
  flaggedTokens: string[];
  checkedTokens: string[];
}

export interface VerifyPitchSlideResult {
  slide: PitchSlideV2;
  issues: PitchVerificationIssue[];
  placeholderCount: number;
  ungroundedNumberCount: number;
}

export interface VerifyPitchQaResult {
  qaItems: PitchQaItem[];
  issues: PitchVerificationIssue[];
  ungroundedNumberCount: number;
}

export interface VerifyPitchDeckResult {
  deck: PitchDeckV2;
  issues: PitchVerificationIssue[];
  totalPlaceholders: number;
  ungroundedNumberCount: number;
  repairedCount: number;
}

const DEFAULT_MAX_PLACEHOLDERS_PER_SLIDE = 2;
const DEFAULT_MAX_PLACEHOLDERS_PER_DECK = 4;

// Structural/ordinal phrases that MUST NOT be flagged as fabricated empirical stats:
// e.g. "3 pillars", "Phase 1", "Step 2", "Top 3", "2-step", "Q3", "第1阶段", "3个维度", "3大支柱"
const STRUCTURAL_ORDINAL_CONTEXT_RE =
  /(?:^|[\s([{"'“「（\-–—])(?:(?:phase|step|stage|tier|level|priority|p|pillar|part|wave|sprint|slide|option|track|version|v|top|next|first|last)\s*#?\s*\d{1,2}|\d{1,2}\s*(?:[-–]\s*(?:step|stage|phase|tier|pillar|week|day|part|option|way|point|prong|layer|column))|\d{1,2}\s+(?:strategic\s+|core\s+|key\s+|main\s+|primary\s+)?(?:pillars?|steps?|stages?|phases?|options?|risks?|priorities|tracks?|themes?|workstreams?|drivers?|levers?|actions?|items?|takeaways?|criteria|dimensions?|areas?|goals?|objectives?|slides?|branches?|points?)|第\s*[一二三四五六七八九十\d]{1,2}\s*[阶步条项类批版轮层页]|(?:\d{1,2})\s*[个大项条步类层维页](?:核心|关键|主要)?(?:支柱|维度|方向|阶段|步骤|主题|要点|风险|方案|目标|策略|任务|模块)?)(?=$|[\s.,;:!?)\]}"'”」）\-–—/])/giu;

// Empirical measurement patterns (unicode-safe: no `\b` after CJK characters!):
const EMPIRICAL_PATTERNS: RegExp[] = [
  // 1. Prefixed currency: $1.5M, $500, ¥20万, €50k, £1,200
  /[$¥€£]\s*\d[\d,]*(?:\.\d+)?(?:\s*(?:k|m|b|t|bn|mn|million|billion|thousand|万|亿))?(?![0-9a-zA-Z])/giu,
  // 2. Suffixed currency (ASCII or CJK, including word-form "12 million dollars")
  /(?<![0-9.])\d[\d,]*(?:\.\d+)?\s*(?:(?:k|m|b|bn|mn|thousand|million|billion|万|亿)\s*)?(?:usd|eur|gbp|cny|rmb|jpy|dollars?|euros?|pounds?|万元|亿元|美元|欧元|人民币|元)(?![a-zA-Z])/giu,
  // 3. Percentages (symbol or word-form: 42%, 3.5 %, 45 percent, 12 pct)
  /(?<![0-9.])\d[\d,]*(?:\.\d+)?\s*(?:%|％|percent\b|pct\b)/giu,
  // 4. Multipliers: 2.5x, 10×, 3.5倍 (avoid matching "2x2" quadrant names)
  /(?<![0-9.x×])\d+(?:\.\d+)?\s*(?:x(?![a-zA-Z0-9])|×(?!\s*\d)|倍)/giu,
  // 5. Magnitudes & technical measurements: 1.5M, 200K, 3B, 50万, 2.4亿, 150ms, 40GB, 12 million
  /(?<![0-9.])\d[\d,]*(?:\.\d+)?\s*(?:(?:k|m|b|bn|mn|ms|kb|mb|gb|tb|qps|rps|tps|thousand|million|billion)(?![a-zA-Z0-9])|万|亿)/giu,
  // 6. Large standalone counts (>= 5 digits, e.g. "40000 users", "1,200,000")
  /(?<![0-9.#-])(?:\d{1,3}(?:,\d{3})+|\d{5,})(?![0-9a-zA-Z-])/gu,
  // 7. ISO dates: 2026-07-20 or 2026/07/20
  /(?<![0-9])(?:19|20)\d{2}[-/](?:0?[1-9]|1[0-2])(?:[-/](?:0?[1-9]|[12]\d|3[01]))?(?![0-9])/gu,
  // 8. Standalone 4-digit years: 1990..2099 (NOT embedded inside longer numbers like #99202911)
  /(?<![0-9])(?:19\d{2}|20\d{2})(?![0-9])/gu,
  // 9. Sample sizes & fractional ratios: n=5, N=120, 3/5
  /\bn\s*=\s*\d[\d,]*\b/giu,
  /(?<![-/0-9])\b\d{1,4}\s*\/\s*\d{1,4}\b(?![-/0-9])/gu,
];

type CanonicalEmpirical =
  | { kind: "currency"; amount: number; scale: string; rawNorm: string }
  | { kind: "percent"; value: number; rawNorm: string }
  | { kind: "multiplier"; value: number; rawNorm: string }
  | { kind: "magnitude"; amount: number; unit: string; rawNorm: string }
  | { kind: "large_count"; value: number; rawNorm: string }
  | { kind: "date"; iso: string; rawNorm: string }
  | { kind: "year"; year: string; rawNorm: string }
  | { kind: "ratio"; num: string; den: string; rawNorm: string }
  | { kind: "sample_n"; n: string; rawNorm: string }
  | { kind: "other"; rawNorm: string };

function normalizeNumericToken(token: string): string {
  return token
    .trim()
    .toLowerCase()
    .replace(/,/g, "")
    .replace(/％/g, "%")
    .replace(/×/g, "x")
    .replace(/\s+/g, "");
}

function normalizeScale(rawScale: string | undefined): string {
  if (!rawScale) return "";
  const s = rawScale.toLowerCase().trim();
  if (s === "thousand" || s === "k") return "k";
  if (s === "million" || s === "mn" || s === "m") return "m";
  if (s === "billion" || s === "bn" || s === "b") return "b";
  if (s === "t") return "t";
  if (s === "万" || s === "万元") return "万";
  if (s === "亿" || s === "亿元") return "亿";
  return s;
}

function canonicalizeEmpiricalToken(token: string): CanonicalEmpirical {
  const rawNorm = normalizeNumericToken(token);

  // Date: 2026-07-20 or 2026/07/20
  if (/^(?:19|20)\d{2}[-/]/.test(rawNorm)) {
    return { kind: "date", iso: rawNorm.replace(/\//g, "-"), rawNorm };
  }

  // Year: 1900..2099
  if (/^(?:19|20)\d{2}$/.test(rawNorm)) {
    return { kind: "year", year: rawNorm, rawNorm };
  }

  // Sample size: n=5
  const nMatch = rawNorm.match(/^n=(\d+)$/);
  if (nMatch) {
    return { kind: "sample_n", n: nMatch[1], rawNorm };
  }

  // Ratio: 3/5
  const ratioMatch = rawNorm.match(/^(\d+)\/(\d+)$/);
  if (ratioMatch) {
    return { kind: "ratio", num: ratioMatch[1], den: ratioMatch[2], rawNorm };
  }

  // Percent: 42%, 45percent, 12pct
  const pctMatch = rawNorm.match(/^(\d+(?:\.\d+)?)(?:%|percent|pct)$/);
  if (pctMatch) {
    return { kind: "percent", value: Number(pctMatch[1]), rawNorm };
  }

  // Currency prefixed: $1.5m, ¥20万, $500
  const curPrefix = rawNorm.match(/^[$¥€£](\d+(?:\.\d+)?)(k|m|b|t|bn|mn|thousand|million|billion|万|亿)?$/);
  if (curPrefix) {
    return {
      kind: "currency",
      amount: Number(curPrefix[1]),
      scale: normalizeScale(curPrefix[2]),
      rawNorm,
    };
  }

  // Currency suffixed: 1.5musd, 12milliondollars, 120万元, 500元, 100美元
  const curSuffix = rawNorm.match(
    /^(\d+(?:\.\d+)?)(k|m|b|bn|mn|thousand|million|billion|万|亿)?(usd|eur|gbp|cny|rmb|jpy|dollars?|euros?|pounds?|万元|亿元|美元|欧元|人民币|元)$/,
  );
  if (curSuffix) {
    const unitScale = curSuffix[3] === "万元" ? "万" : curSuffix[3] === "亿元" ? "亿" : "";
    return {
      kind: "currency",
      amount: Number(curSuffix[1]),
      scale: normalizeScale(curSuffix[2] || unitScale),
      rawNorm,
    };
  }

  // Multiplier: 2.5x, 3倍
  const multMatch = rawNorm.match(/^(\d+(?:\.\d+)?)(?:x|倍)$/);
  if (multMatch) {
    return { kind: "multiplier", value: Number(multMatch[1]), rawNorm };
  }

  // Magnitude / technical unit: 15k, 1.5m, 150ms, 50万, 12million
  const magMatch = rawNorm.match(/^(\d+(?:\.\d+)?)(k|m|b|bn|mn|ms|kb|mb|gb|tb|qps|rps|tps|thousand|million|billion|万|亿)$/);
  if (magMatch) {
    return {
      kind: "magnitude",
      amount: Number(magMatch[1]),
      unit: normalizeScale(magMatch[2]),
      rawNorm,
    };
  }

  // Large count: 15000 (comma-formatted >= 1,000 or >= 5 digits)
  if (/^\d{4,}$/.test(rawNorm)) {
    return { kind: "large_count", value: Number(rawNorm), rawNorm };
  }

  return { kind: "other", rawNorm };
}

function scaleMultiplier(scale: string): number | null {
  switch (scale) {
    case "":
      return 1;
    case "k":
      return 1_000;
    case "万":
      return 10_000;
    case "m":
      return 1_000_000;
    case "亿":
      return 100_000_000;
    case "b":
      return 1_000_000_000;
    case "t":
      return 1_000_000_000_000;
    default:
      return null;
  }
}

function canonicalAbsoluteValue(amount: number, scale: string): number | null {
  if (!Number.isFinite(amount)) return null;
  const mult = scaleMultiplier(scale);
  if (mult === null) return null;
  const val = amount * mult;
  // Normalize floating point artifacts like 1.5 * 10000 or 2.4 * 1e8
  return Number.isFinite(val) ? Math.round(val * 1_000) / 1_000 : null;
}

function empiricalKey(c: CanonicalEmpirical): string {
  switch (c.kind) {
    case "currency": {
      const abs = canonicalAbsoluteValue(c.amount, c.scale);
      return abs !== null ? `cur_abs:${abs}` : `cur:${c.amount}:${c.scale}`;
    }
    case "percent":
      return `pct:${c.value}`;
    case "multiplier":
      return `mult:${c.value}`;
    case "magnitude": {
      const abs = canonicalAbsoluteValue(c.amount, c.unit);
      return abs !== null ? `num_abs:${abs}` : `mag:${c.amount}:${c.unit}`;
    }
    case "large_count":
      return `num_abs:${c.value}`;
    case "date":
      return `date:${c.iso}`;
    case "year":
      return `yr:${c.year}`;
    case "ratio":
      return `rat:${c.num}/${c.den}`;
    case "sample_n":
      return `n:${c.n}`;
    default:
      return `raw:${c.rawNorm}`;
  }
}

/**
 * Extracts empirical measurement tokens from `text` while skipping harmless
 * structural ordinals ("3 pillars", "Phase 1", "Step 2", "Top 3", "16/9", "2x2").
 */
export function extractEmpiricalNumberTokens(text: string): string[] {
  if (!text.trim()) return [];
  // Mask out structural ordinal spans so numbers inside them aren't inspected as empirical metrics
  const masked = text.replace(STRUCTURAL_ORDINAL_CONTEXT_RE, (match) => " ".repeat(match.length));
  const matches: Array<{ start: number; end: number; raw: string }> = [];

  for (const re of EMPIRICAL_PATTERNS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(masked)) !== null) {
      const raw = m[0].trim();
      if (!raw) continue;
      if (/^(?:16\s*\/\s*9|4\s*\/\s*3|24\s*\/\s*7)$/i.test(raw)) continue;
      matches.push({ start: m.index, end: m.index + m[0].length, raw });
    }
  }

  // Keep longest non-overlapping spans (so "$1.5M" isn't shadowed or duplicated by "1.5M",
  // and "2026-07-20" isn't duplicated by "2026")
  matches.sort((a, b) => (b.end - b.start) - (a.end - a.start) || a.start - b.start);
  const kept: Array<{ start: number; end: number; raw: string }> = [];
  for (const cand of matches) {
    const overlaps = kept.some((k) => cand.start < k.end && cand.end > k.start);
    if (!overlaps) kept.push(cand);
  }
  kept.sort((a, b) => a.start - b.start);
  return kept.map((k) => k.raw);
}

function collectAllowedEmpiricalIndex(corpus: string, rollupNumbers: Iterable<number | string>): {
  keys: Set<string>;
  standaloneIntegers: Set<string>;
  normalizedCorpus: string;
} {
  const keys = new Set<string>();
  const standaloneIntegers = new Set<string>();
  const normalizedCorpus = corpus.toLowerCase().replace(/,/g, "");

  for (const num of rollupNumbers) {
    const s = String(num).trim();
    if (!s) continue;
    const pct = s.match(/^(\d+(?:\.\d+)?)%$/);
    if (pct) {
      keys.add(`pct:${Number(pct[1])}`);
      standaloneIntegers.add(String(Number(pct[1])));
      continue;
    }
    const parsed = Number(s);
    if (Number.isFinite(parsed)) {
      standaloneIntegers.add(String(parsed));
      keys.add(`pct:${parsed}`);
      keys.add(`num_abs:${parsed}`);
      if (parsed >= 1900 && parsed <= 2099) keys.add(`yr:${parsed}`);
    }
  }

  // Extract canonical tokens from the entire source corpus using non-overlapping longest spans
  // so "$15,000" is indexed ONLY as currency (`cur_abs:15000`) and not also as a bare large_count (`num_abs:15000`),
  // and "$1.5M" is not also indexed as a non-currency magnitude.
  const corpusMatches: Array<{ start: number; end: number; raw: string }> = [];
  for (const re of EMPIRICAL_PATTERNS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(corpus)) !== null) {
      const raw = m[0].trim();
      if (!raw) continue;
      corpusMatches.push({ start: m.index, end: m.index + m[0].length, raw });
    }
  }
  corpusMatches.sort((a, b) => (b.end - b.start) - (a.end - a.start) || a.start - b.start);
  const keptCorpusMatches: Array<{ start: number; end: number; raw: string }> = [];
  for (const cand of corpusMatches) {
    const overlaps = keptCorpusMatches.some((k) => cand.start < k.end && cand.end > k.start);
    if (!overlaps) keptCorpusMatches.push(cand);
  }
  for (const item of keptCorpusMatches) {
    const canon = canonicalizeEmpiricalToken(item.raw);
    keys.add(empiricalKey(canon));
    if (canon.kind === "date") {
      keys.add(`yr:${canon.iso.slice(0, 4)}`);
    }
    if (canon.kind === "ratio") {
      standaloneIntegers.add(canon.num);
      standaloneIntegers.add(canon.den);
    }
    if (canon.kind === "sample_n") {
      standaloneIntegers.add(canon.n);
    }
    if (canon.kind === "magnitude") {
      const abs = canonicalAbsoluteValue(canon.amount, canon.unit);
      if (abs !== null) {
        standaloneIntegers.add(String(abs));
      }
    }
  }

  // Standalone numbers (bounded on both sides by non-digits — prevents "2029" inside "#99202911"!)
  // Use `extractEmpiricalNumberTokens`-style boundaries while excluding currency-prefixed/scaled numbers
  // from spuriously registering as bare plain counts.
  const currencySpans: Array<{ start: number; end: number }> = [];
  const curPrefixScan = /[$¥€£]\s*\d[\d,]*(?:\.\d+)?(?:\s*(?:k|m|b|t|bn|mn|million|billion|thousand|万|亿))?(?![0-9a-zA-Z])/giu;
  let cm: RegExpExecArray | null;
  while ((cm = curPrefixScan.exec(normalizedCorpus)) !== null) {
    currencySpans.push({ start: cm.index, end: cm.index + cm[0].length });
  }
  const curSuffixScan = /(?<![0-9.])\d[\d,]*(?:\.\d+)?\s*(?:(?:k|m|b|bn|mn|thousand|million|billion|万|亿)\s*)?(?:usd|eur|gbp|cny|rmb|jpy|dollars?|euros?|pounds?|万元|亿元|美元|欧元|人民币|元)(?![a-zA-Z])/giu;
  while ((cm = curSuffixScan.exec(normalizedCorpus)) !== null) {
    currencySpans.push({ start: cm.index, end: cm.index + cm[0].length });
  }
  for (const m of normalizedCorpus.matchAll(/(?<![0-9.])\d+(?:\.\d+)?(?![0-9])/g)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const insideCurrency = currencySpans.some((sp) => start >= sp.start && end <= sp.end);
    const parsed = Number(m[0]);
    if (Number.isFinite(parsed)) {
      if (!insideCurrency) {
        standaloneIntegers.add(String(parsed));
      }
      // Record large standalone non-currency numbers (>= 1000) under `num_abs:` so scale-equivalent forms
      // like "15000" <-> "15k" / "1.5万" match cleanly while small plain numbers never match scaled magnitudes.
      if (!insideCurrency && parsed >= 1000) {
        keys.add(`num_abs:${Math.round(parsed * 1_000) / 1_000}`);
      }
    }
  }

  return { keys, standaloneIntegers, normalizedCorpus };
}

/**
 * Smart numeric grounding verifier: verifies empirical measurements (`%`,
 * currency `$¥€£` & CJK `元/万元/美元`, multipliers `2.5x/倍`, magnitudes
 * `K/M/B/万/亿`, word-form stats, large counts, ISO dates/years, sample ratios)
 * against the allowed source corpus and Stage 0 rollup numbers.
 * Blocks substring false-matches (`0%` in `100%`, `5k` in `15k`, `2029` in `#99202911`)
 * and currency scale inflation (`$500` -> `$500M`), while sparing harmless
 * structural ordinals (`"3 pillars"`, `"Phase 1"`, `"Step 2"`, `"Top 3"`).
 */
export function verifyNumericGrounding(
  text: string,
  allowedCorpus: string,
  rollupNumbers: Iterable<number | string> = [],
): NumericGroundingResult {
  const checkedTokens = extractEmpiricalNumberTokens(text);
  if (checkedTokens.length === 0) {
    return { grounded: true, flaggedTokens: [], checkedTokens: [] };
  }

  const index = collectAllowedEmpiricalIndex(allowedCorpus, rollupNumbers);
  const flaggedTokens: string[] = [];

  for (const token of checkedTokens) {
    const canon = canonicalizeEmpiricalToken(token);
    const key = empiricalKey(canon);

    if (index.keys.has(key)) {
      continue;
    }

    if (canon.kind === "ratio") {
      const phraseRe = new RegExp(`(?<![0-9])${canon.num}\\s*(?:\\/|of|out\\s+of|in)\\s*${canon.den}(?![0-9])`, "i");
      if (
        phraseRe.test(index.normalizedCorpus) ||
        (index.standaloneIntegers.has(canon.num) && index.standaloneIntegers.has(canon.den))
      ) {
        continue;
      }
      flaggedTokens.push(token);
      continue;
    }

    if (canon.kind === "sample_n") {
      if (index.standaloneIntegers.has(canon.n)) continue;
      flaggedTokens.push(token);
      continue;
    }

    if (canon.kind === "year") {
      if (index.standaloneIntegers.has(canon.year)) continue;
      flaggedTokens.push(token);
      continue;
    }

    if (canon.kind === "large_count") {
      if (index.standaloneIntegers.has(String(canon.value))) continue;
      flaggedTokens.push(token);
      continue;
    }

    if (canon.kind === "magnitude") {
      const abs = canonicalAbsoluteValue(canon.amount, canon.unit);
      if (abs !== null && index.standaloneIntegers.has(String(abs))) continue;
      flaggedTokens.push(token);
      continue;
    }

    // All other empirical units (currency with exact scale/absolute value, percent, multiplier, technical unit, date)
    // require an exact canonical match in `index.keys`.
    flaggedTokens.push(token);
  }

  return {
    grounded: flaggedTokens.length === 0,
    flaggedTokens,
    checkedTokens,
  };
}

/**
 * Builds the allowed source corpus string, valid citation IDs, and computed
 * Stage 0 rollup/chart/KPI numbers from a `PitchSignalDigest` + optional
 * `contextNotes` + `sourcePassages`.
 */
export function buildPitchGroundingContext(
  digest: PitchSignalDigest,
  opts?: Pick<VerifyPitchOptions, "contextNotes" | "sourcePassages" | "webSources" | "researchBrief" | "verifiedImageUrls" | "restrictToSelectedSources">,
): PitchGroundingContext {
  const validTopicIds = new Set<string>(Object.keys(digest.topicHashes));
  validTopicIds.add(digest.rootTopicId);
  for (const brief of digest.topicBriefs) validTopicIds.add(brief.topicId);
  for (const sum of digest.summaries) {
    validTopicIds.add(sum.summaryTopicId);
    validTopicIds.add(sum.id);
  }
  for (const rel of digest.relationships) validTopicIds.add(rel.id);

  const validCitationIds = new Set<string>();
  for (const c of digest.citations) validCitationIds.add(c.citationId);
  for (const q of digest.verbatimQuotes ?? []) validCitationIds.add(q.citationId);
  for (const p of opts?.sourcePassages ?? []) validCitationIds.add(p.id);

  const validAssetResourceIds = new Set<string>();
  for (const img of digest.images ?? []) validAssetResourceIds.add(img.resourceId);

  const verifiedImageUrls = opts?.verifiedImageUrls
    ? new Set(Array.from(opts.verifiedImageUrls).filter((u) => isSafeExternalAssetUrl(u)))
    : undefined;

  const topicPartsById = new Map<string, string[]>();
  const addTopicPart = (topicId: string, text: string | undefined) => {
    const trimmed = text?.trim();
    if (!trimmed) return;
    const list = topicPartsById.get(topicId);
    if (list) list.push(trimmed);
    else topicPartsById.set(topicId, [trimmed]);
  };
  const citationPartsById = new Map<string, string[]>();
  const addCitationPart = (citationId: string, text: string | undefined) => {
    const trimmed = text?.trim();
    if (!trimmed) return;
    const list = citationPartsById.get(citationId);
    if (list) list.push(trimmed);
    else citationPartsById.set(citationId, [trimmed]);
  };
  const quotePassages: string[] = [];
  const quotePassagesByCitationId = new Map<string, string[]>();
  const addQuotePassage = (text: string | undefined, citationId?: string) => {
    const trimmed = text?.trim();
    if (!trimmed) return;
    quotePassages.push(trimmed);
    if (citationId) {
      const passages = quotePassagesByCitationId.get(citationId);
      if (passages) passages.push(trimmed);
      else quotePassagesByCitationId.set(citationId, [trimmed]);
    }
  };

  addTopicPart(digest.rootTopicId, digest.rootTitle);
  addTopicPart(digest.rootTopicId, digest.rootSubtitle);
  addQuotePassage(digest.rootTitle);
  addQuotePassage(digest.rootSubtitle);
  const corpusParts: string[] = [
    serializePitchSignalDigest(digest, 32_000),
    digest.rootTitle,
    digest.rootSubtitle ?? "",
  ];
  for (const brief of digest.topicBriefs) {
    for (const text of [brief.title, brief.subtitle, brief.noteExcerpt, brief.calloutText, brief.edgeLabel]) {
      addQuotePassage(text);
    }
    corpusParts.push(brief.title);
    addTopicPart(brief.topicId, brief.title);
    if (brief.subtitle) {
      corpusParts.push(brief.subtitle);
      addTopicPart(brief.topicId, brief.subtitle);
    }
    if (brief.noteExcerpt) {
      corpusParts.push(brief.noteExcerpt);
      addTopicPart(brief.topicId, brief.noteExcerpt);
    }
    if (brief.calloutText) {
      corpusParts.push(brief.calloutText);
      addTopicPart(brief.topicId, brief.calloutText);
    }
    if (brief.edgeLabel) {
      corpusParts.push(brief.edgeLabel);
      addTopicPart(brief.topicId, brief.edgeLabel);
    }
    for (const p of brief.properties ?? []) {
      addQuotePassage(p.key);
      addQuotePassage(p.value);
      const propText = `${p.key} ${p.value}`;
      corpusParts.push(propText);
      addTopicPart(brief.topicId, propText);
    }
    if (brief.task?.startDate) {
      corpusParts.push(brief.task.startDate);
      addTopicPart(brief.topicId, brief.task.startDate);
    }
    if (brief.task?.dueDate) {
      corpusParts.push(brief.task.dueDate);
      addTopicPart(brief.topicId, brief.task.dueDate);
    }
    if (typeof brief.task?.progress === "number") {
      corpusParts.push(`${brief.task.progress}%`);
      addTopicPart(brief.topicId, `${brief.task.progress}%`);
    }
  }
  for (const c of digest.citations) {
    corpusParts.push(c.sourceName);
    addCitationPart(c.citationId, c.sourceName);
    addTopicPart(c.topicId, c.sourceName);
    if (c.locator) {
      corpusParts.push(c.locator);
      addCitationPart(c.citationId, c.locator);
      addTopicPart(c.topicId, c.locator);
    }
    if (c.quote) {
      addQuotePassage(c.quote, c.citationId);
      corpusParts.push(c.quote);
      addCitationPart(c.citationId, c.quote);
      addTopicPart(c.topicId, c.quote);
    }
  }
  for (const q of digest.verbatimQuotes ?? []) {
    addQuotePassage(q.verbatim, q.citationId);
    addCitationPart(q.citationId, q.attribution);
    addCitationPart(q.citationId, q.locator);
    addCitationPart(q.citationId, q.verbatim);
    addTopicPart(q.topicId, q.verbatim);
  }
  for (const s of digest.summaries) {
    addQuotePassage(s.text);
    for (const text of s.childrenTexts) addQuotePassage(text);
    corpusParts.push(s.text, ...s.childrenTexts);
    addTopicPart(s.summaryTopicId, s.text);
    addTopicPart(s.id, s.text);
    for (const ct of s.childrenTexts) {
      addTopicPart(s.summaryTopicId, ct);
      addTopicPart(s.id, ct);
    }
  }
  for (const rel of digest.relationships) {
    const relText = `${rel.fromTitle} ${rel.semanticKind} ${rel.title ?? ""} ${rel.toTitle}`.trim();
    addTopicPart(rel.id, relText);
  }
  for (const kpi of digest.kpiCandidates ?? []) {
    const kpiText = `${kpi.label} ${kpi.value} ${kpi.unit ?? ""} ${kpi.delta ?? ""}`;
    corpusParts.push(kpiText);
    addTopicPart(kpi.topicId, kpiText);
  }
  for (const ch of digest.chartCandidates ?? []) {
    corpusParts.push(ch.title, ch.unit ?? "", ...ch.categories);
    addTopicPart(ch.parentId, `${ch.title} ${ch.unit ?? ""} ${ch.categories.join(" ")}`);
    for (const ser of ch.series) {
      corpusParts.push(ser.name, ...ser.values.map((v) => String(v)));
      addTopicPart(ch.parentId, `${ser.name} ${ser.values.join(" ")}`);
    }
  }
  if (opts?.contextNotes?.trim()) {
    corpusParts.push(opts.contextNotes.trim());
    addQuotePassage(opts.contextNotes);
  }
  for (const p of opts?.sourcePassages ?? []) {
    addQuotePassage(p.quote, p.id);
    corpusParts.push(p.sourceName, p.quote, p.locator ?? "");
    addCitationPart(p.id, p.sourceName);
    addCitationPart(p.id, p.locator);
    addCitationPart(p.id, p.quote);
  }
  if (opts?.researchBrief?.trim()) {
    corpusParts.push(opts.researchBrief.trim());
    addTopicPart(digest.rootTopicId, opts.researchBrief.trim());
  }
  for (const ws of opts?.webSources ?? []) {
    addQuotePassage(ws.title);
    addQuotePassage(ws.description);
    corpusParts.push(ws.title, ws.description ?? "", ws.domain ?? "");
    addTopicPart(digest.rootTopicId, `${ws.title} ${ws.description ?? ""}`);
  }

  const allowedCorpus = corpusParts.filter(Boolean).join("\n");
  const topicCorpusById = new Map<string, string>();
  for (const [id, parts] of topicPartsById) {
    topicCorpusById.set(id, parts.join("\n"));
  }
  const citationCorpusById = new Map<string, string>();
  for (const [id, parts] of citationPartsById) {
    citationCorpusById.set(id, parts.join("\n"));
  }

  const rollupNumbers = new Set<string>();
  const allowedPlainNumbers = new Set<number>();
  const addNum = (n: number | undefined) => {
    if (typeof n === "number" && Number.isFinite(n)) {
      rollupNumbers.add(String(n));
      allowedPlainNumbers.add(n);
    }
  };
  addNum(digest.topology.nodeCount);
  addNum(digest.topology.maxDepth);
  addNum(digest.topology.branchCount);
  addNum(digest.topology.floatingCount);
  addNum(digest.topology.notesCount);
  addNum(digest.topology.propertiesCount);
  addNum(digest.topology.citationsCount);
  addNum(digest.topology.tasksCount);
  addNum(digest.tasks.total);
  addNum(digest.tasks.byStatus.todo);
  addNum(digest.tasks.byStatus.in_progress);
  addNum(digest.tasks.byStatus.done);
  addNum(digest.tasks.byStatus.blocked);
  if (digest.tasks.total > 0) {
    addNum(Math.round((digest.tasks.byStatus.done / digest.tasks.total) * 100));
    addNum(Math.round((digest.tasks.byStatus.blocked / digest.tasks.total) * 100));
  }
  if (digest.tasks.averageProgress !== undefined) {
    addNum(digest.tasks.averageProgress);
    rollupNumbers.add(`${digest.tasks.averageProgress}%`);
  }
  for (const b of digest.branches) {
    addNum(b.subtreeSize);
    addNum(b.directChildCount);
    addNum(b.taskCount);
    addNum(b.blockedTaskCount);
    addNum(b.citationCount);
  }
  for (const kpi of digest.kpiCandidates ?? []) {
    addNum(kpi.numericValue);
  }
  for (const ch of digest.chartCandidates ?? []) {
    for (const ser of ch.series) {
      for (const v of ser.values) addNum(v);
    }
  }
  for (const m of allowedCorpus.replace(/,/g, "").matchAll(/(?<![0-9.])-?\d+(?:\.\d+)?(?![0-9])/g)) {
    const parsed = Number(m[0]);
    if (Number.isFinite(parsed)) allowedPlainNumbers.add(parsed);
  }

  if (opts?.restrictToSelectedSources) {
    const selected = opts.sourcePassages ?? [];
    const selectedCorpus = [...selected.map((p) => p.quote), ...(opts.webSources ?? []).map((s) => s.description ?? ""), opts.researchBrief ?? ""].join("\n");
    const numbers = new Set<number>();
    for (const match of selectedCorpus.replace(/,/g, "").matchAll(/(?<![0-9.])-?\d+(?:\.\d+)?(?![0-9])/g)) numbers.add(Number(match[0]));
    return {
      validTopicIds, validCitationIds: new Set(selected.map((p) => p.id)), validAssetResourceIds,
      ...(verifiedImageUrls ? { verifiedImageUrls } : {}),
      allowedCorpus: selectedCorpus, rollupNumbers: new Set(), allowedPlainNumbers: numbers,
      rootTopicId: digest.rootTopicId, topicCorpusById: new Map(),
      citationCorpusById: new Map(selected.map((p) => [p.id, p.quote])),
      quotePassages: selected.map((p) => p.quote), quotePassagesByCitationId: new Map(selected.map((p) => [p.id, [p.quote]])),
    };
  }
  return {
    validTopicIds,
    validCitationIds,
    validAssetResourceIds,
    ...(verifiedImageUrls ? { verifiedImageUrls } : {}),
    allowedCorpus,
    rollupNumbers,
    allowedPlainNumbers,
    rootTopicId: digest.rootTopicId,
    topicCorpusById,
    citationCorpusById,
    quotePassages,
    quotePassagesByCitationId,
  };
}

function isPlainNumberAllowed(val: number, allowedPlainNumbers: ReadonlySet<number>): boolean {
  if (allowedPlainNumbers.has(val)) return true;
  for (const allowed of allowedPlainNumbers) {
    if (arePitchChartValuesEqual(allowed, val)) return true;
  }
  return false;
}

function pruneSourceRefs(
  refs: SlideSourceRef[],
  validTopicIds: ReadonlySet<string>,
  validCitationIds: ReadonlySet<string>,
  slideId: string,
  issues: PitchVerificationIssue[],
): SlideSourceRef[] {
  const kept: SlideSourceRef[] = [];
  for (const ref of refs) {
    if (!validTopicIds.has(ref.topicId)) {
      issues.push({
        code: "INVALID_SOURCE_REF_PRUNED",
        slideId,
        message: `Removed unknown sourceRef topicId "${ref.topicId}".`,
        repaired: true,
      });
      continue;
    }
    if (ref.citationId && !validCitationIds.has(ref.citationId)) {
      issues.push({
        code: "INVALID_SOURCE_REF_PRUNED",
        slideId,
        message: `Pruned unknown sourceRef citationId "${ref.citationId}".`,
        repaired: true,
      });
      const { citationId: _dropped, ...rest } = ref;
      kept.push(rest);
      continue;
    }
    kept.push(ref);
  }
  return kept;
}

function normalizeQuoteForMatch(text: string): string {
  return text
    .normalize("NFC")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

function isQuoteGroundedInCorpus(verbatim: string, passages: readonly string[]): boolean {
  const normQuote = normalizeQuoteForMatch(verbatim);
  if (!normQuote) return false;
  // A quote must be a contiguous excerpt of one original passage. Word overlap
  // can approve deleted negations, reordered claims, and cross-source stitching.
  const wordCharacter = /[\p{Script=Latin}\p{N}_]/u;
  return passages.some((passage) => {
    const normalized = normalizeQuoteForMatch(passage);
    let index = normalized.indexOf(normQuote);
    while (index >= 0) {
      const end = index + normQuote.length;
      const before = normalized[index - 1] ?? "";
      const after = normalized[end] ?? "";
      const startsInsideWord = wordCharacter.test(normQuote[0]) && (
        wordCharacter.test(before) || (before === "'" && wordCharacter.test(normalized[index - 2] ?? ""))
      );
      const endsInsideWord = wordCharacter.test(normQuote.at(-1)!) && (
        wordCharacter.test(after) || (after === "'" && wordCharacter.test(normalized[end + 1] ?? ""))
      );
      if (!startsInsideWord && !endsInsideWord) return true;
      index = normalized.indexOf(normQuote, index + 1);
    }
    return false;
  });
}

function buildScopedCorpusForRefs(
  refs: readonly SlideSourceRef[],
  ctx: Pick<PitchGroundingContext, "rootTopicId" | "topicCorpusById" | "citationCorpusById">,
): { corpus: string; allowRollups: boolean } | null {
  if (refs.length === 0) return null;
  const parts: string[] = [];
  let allowRollups = false;
  for (const ref of refs) {
    if (ref.citationId) {
      const citText = ctx.citationCorpusById.get(ref.citationId);
      if (citText) {
        parts.push(citText);
        continue;
      }
    }
    const topicText = ctx.topicCorpusById.get(ref.topicId);
    if (topicText) parts.push(topicText);
    if (ref.topicId === ctx.rootTopicId || ref.field === "task" || ref.field === "summary") {
      allowRollups = true;
    }
  }
  if (parts.length === 0) return null;
  return { corpus: parts.join("\n"), allowRollups };
}

function verifyGroundedText(
  gt: GroundedText,
  ctx: PitchGroundingContext,
  slideId: string,
  issues: PitchVerificationIssue[],
): { next: GroundedText; ungroundedCount: number } {
  const sourceRefs = pruneSourceRefs(
    gt.sourceRefs ?? [],
    ctx.validTopicIds,
    ctx.validCitationIds,
    slideId,
    issues,
  );
  let epistemic = gt.epistemic;
  let groundingWarning = gt.groundingWarning;
  let placeholderPrompt = gt.placeholderPrompt;
  let ungroundedCount = 0;
  const invalidRefs = (gt.sourceRefs ?? []).filter((ref) =>
    !ctx.validTopicIds.has(ref.topicId) || (ref.citationId && !ctx.validCitationIds.has(ref.citationId)),
  );
  if (invalidRefs.length) {
    epistemic = "placeholder";
    const invalidNames = invalidRefs.slice(0, 3).map((ref) =>
      !ctx.validTopicIds.has(ref.topicId) ? `topic ${ref.topicId}` : `citation ${ref.citationId}`,
    );
    groundingWarning = [`Invalid source reference: ${invalidNames.join(", ")}.`, groundingWarning].filter(Boolean).join(" ").slice(0, 240);
    placeholderPrompt ??= "Reconnect this claim to a valid source before presenting.";
  }

  if (epistemic === "source" && sourceRefs.length === 0) {
    epistemic = "synthesis";
  }

  const numCheck = verifyNumericGrounding(gt.text, ctx.allowedCorpus, ctx.rollupNumbers);
  if (!numCheck.grounded) {
    ungroundedCount = numCheck.flaggedTokens.length;
    if (epistemic === "source" || epistemic === "synthesis") {
      epistemic = "placeholder";
      groundingWarning = `Verify ungrounded figure(s): ${numCheck.flaggedTokens.slice(0, 4).join(", ")}`.slice(0, 240);
      if (!placeholderPrompt) {
        placeholderPrompt = `Confirm or replace: ${numCheck.flaggedTokens.slice(0, 3).join(", ")}`.slice(0, 240);
      }
      issues.push({
        code: "UNGROUNDED_EMPIRICAL_NUMBER",
        slideId,
        message: `Downgraded claim containing ungrounded empirical figure(s): ${numCheck.flaggedTokens.join(", ")}.`,
        repaired: true,
      });
    }
  } else if (
    epistemic === "source" &&
    sourceRefs.length > 0 &&
    numCheck.checkedTokens.length > 0
  ) {
    // Source-scoped verification: a "source" claim with empirical figures must be
    // supported by the specific topic(s)/citation(s) it cites, not borrowed from an
    // unrelated branch or source passage elsewhere in the document.
    const scoped = buildScopedCorpusForRefs(sourceRefs, ctx);
    if (scoped) {
      const scopedCheck = verifyNumericGrounding(
        gt.text,
        scoped.corpus,
        scoped.allowRollups ? ctx.rollupNumbers : undefined,
      );
      if (!scopedCheck.grounded) {
        ungroundedCount = scopedCheck.flaggedTokens.length;
        epistemic = "placeholder";
        groundingWarning = `Cited source does not support figure(s): ${scopedCheck.flaggedTokens.slice(0, 4).join(", ")}`.slice(0, 240);
        if (!placeholderPrompt) {
          placeholderPrompt = `Verify cited source supports: ${scopedCheck.flaggedTokens.slice(0, 3).join(", ")}`.slice(0, 240);
        }
        issues.push({
          code: "UNGROUNDED_EMPIRICAL_NUMBER",
          slideId,
          message: `Downgraded claim whose cited sourceRefs do not support empirical figure(s): ${scopedCheck.flaggedTokens.join(", ")}.`,
          repaired: true,
        });
      }
    }
  }

  return {
    next: {
      text: gt.text,
      epistemic,
      sourceRefs,
      ...(placeholderPrompt ? { placeholderPrompt } : {}),
      ...(groundingWarning ? { groundingWarning } : {}),
    },
    ungroundedCount,
  };
}

function forEachGroundedInSlide(
  slide: PitchSlideV2,
  visitor: (gt: GroundedText) => GroundedText,
): void {
  for (const block of slide.blocks) {
    switch (block.kind) {
      case "cards":
        for (const item of block.items) {
          item.body = visitor(item.body);
        }
        break;
      case "table":
        for (const row of block.rows) {
          row.cells = row.cells.map(visitor);
        }
        break;
      case "timeline":
        for (const item of block.items) {
          item.detail = visitor(item.detail);
        }
        break;
      case "callout":
        block.content = visitor(block.content);
        break;
      case "bullets":
        for (const item of block.items) {
          if (item.detail) item.detail = visitor(item.detail);
        }
        break;
      case "subtree-diagram":
        if (block.caption) block.caption = visitor(block.caption);
        break;
      case "quote":
        if (block.implication) block.implication = visitor(block.implication);
        break;
      case "visual-media":
        if (block.caption) block.caption = visitor(block.caption);
        break;
      case "quadrant":
        for (const item of block.items) {
          item.rationale = visitor(item.rationale);
        }
        break;
    }
  }
  if (slide.footerTakeaway) {
    slide.footerTakeaway = visitor(slide.footerTakeaway);
  }
}

function derivedBlockId(base: string, suffix: string): string {
  return `${base.slice(0, 63 - suffix.length)}-${suffix}`;
}

function blocksToFallbackBullets(blocks: SlideBlock[], slideId: string, headline: string): BulletsSlideBlock {
  const items: SlideBulletItem[] = [];
  for (const blk of blocks) {
    if (items.length >= 5) break;
    if (blk.kind === "bullets") {
      for (const it of blk.items) {
        if (items.length < 5) items.push(it);
      }
    } else if (blk.kind === "cards") {
      for (const c of blk.items) {
        if (items.length < 5) items.push({ lead: c.title, detail: c.body, badge: c.badge });
      }
    } else if (blk.kind === "table") {
      for (const r of blk.rows) {
        if (items.length < 5 && r.cells.length > 0) {
          items.push({
            lead: r.cells[0].text.slice(0, 120) || "Item",
            detail: r.cells.length > 1
              ? {
                  ...r.cells[1],
                  text: r.cells.slice(1).map((c) => c.text).join(" · ").slice(0, 400),
                }
              : undefined,
          });
        }
      }
    } else if (blk.kind === "timeline") {
      for (const t of blk.items) {
        if (items.length < 5) {
          items.push({ lead: `${t.step} ${t.title}`, detail: t.detail, status: t.status, badge: t.timeframe });
        }
      }
    } else if (blk.kind === "quadrant") {
      for (const q of blk.items) {
        if (items.length < 5) {
          items.push({ lead: q.label, detail: q.rationale, badge: q.badge });
        }
      }
    } else if (blk.kind === "quote") {
      items.push({
        lead: blk.attribution || "Quote",
        detail: blk.implication ?? { text: blk.verbatim.slice(0, 300), epistemic: "source", sourceRefs: [] },
      });
    } else if (blk.kind === "callout") {
      items.push({ lead: blk.label, detail: blk.content });
    }
  }
  if (items.length === 0) {
    items.push({
      lead: headline.slice(0, 140),
      detail: { text: headline, epistemic: "synthesis", sourceRefs: [] },
    });
  }
  return { kind: "bullets", id: derivedBlockId(slideId, "bullets"), items: items.slice(0, 5) };
}

function quadrantBlockToCards(block: Extract<SlideBlock, { kind: "quadrant" }>, slideId: string): CardsSlideBlock {
  const items: SlideCardItem[] = block.items.slice(0, 6).map((item, idx) => ({
    id: item.id || derivedBlockId(slideId, `card-${idx + 1}`),
    title: item.label,
    badge: item.badge,
    body: item.rationale,
  }));
  return { kind: "cards", id: derivedBlockId(slideId, "cards"), items };
}

function repairArchetypeGates(
  slide: PitchSlideV2,
  ctx: PitchGroundingContext,
  digest: PitchSignalDigest,
  issues: PitchVerificationIssue[],
  chartMatches: readonly (PitchChartSourceMatch | undefined)[],
  groundingWarnings: PitchGroundingWarning[],
): { ungroundedChartNumbers: number; chartRepaired?: boolean } {
  const {
    validTopicIds,
    validCitationIds,
    validAssetResourceIds,
    verifiedImageUrls,
    allowedCorpus,
    allowedPlainNumbers,
  } = ctx;
  const allArchetypesSet = new Set<SlideArchetype>(ALL_SLIDE_ARCHETYPES);
  const nextBlocks: SlideBlock[] = [];
  let quadrantRepaired = false;
  let chartRepaired = false;
  let quoteRepaired = false;
  let ungroundedChartNumbers = 0;
  const usedBlockIds = new Set(slide.blocks.map((block) => block.id));

  for (const [blockIndex, blk] of slide.blocks.entries()) {
    if (blk.kind === "subtree-diagram") {
      if (!validTopicIds.has(blk.rootTopicId)) {
        const fallbackBranch =
          slide.sourceTopicIds.find((id) => validTopicIds.has(id)) ??
          digest.branches[0]?.topicId ??
          digest.rootTopicId;
        blk.rootTopicId = fallbackBranch;
        issues.push({
          code: "INVALID_SOURCE_REF_PRUNED",
          slideId: slide.slideId,
          message: `Replaced unknown subtree-diagram rootTopicId with "${fallbackBranch}".`,
          repaired: true,
        });
      }
      if (blk.highlightTopicIds) {
        blk.highlightTopicIds = blk.highlightTopicIds.filter((id) => validTopicIds.has(id));
      }
      nextBlocks.push(blk);
      continue;
    }

    if (blk.kind === "quadrant") {
      const xLow = blk.xAxis?.[0]?.trim() ?? "";
      const xHigh = blk.xAxis?.[1]?.trim() ?? "";
      const yLow = blk.yAxis?.[0]?.trim() ?? "";
      const yHigh = blk.yAxis?.[1]?.trim() ?? "";
      const axesValid =
        xLow.length > 0 &&
        xHigh.length > 0 &&
        yLow.length > 0 &&
        yHigh.length > 0 &&
        xLow.toLowerCase() !== xHigh.toLowerCase() &&
        yLow.toLowerCase() !== yHigh.toLowerCase();
      const validItems = (blk.items ?? []).filter(
        (it) => it.label.trim().length > 0 && it.rationale.text.trim().length > 0,
      );
      if (!axesValid || validItems.length < 2) {
        quadrantRepaired = true;
        issues.push({
          code: "quadrant_gate_repaired",
          slideId: slide.slideId,
          message: "Repaired invalid quadrant block (missing distinct X/Y axes or >=2 items with rationale).",
          repaired: true,
        });
        if (blk.items.length >= 2) {
          nextBlocks.push(quadrantBlockToCards(blk, slide.slideId));
        } else {
          nextBlocks.push(blocksToFallbackBullets([blk], slide.slideId, slide.headline));
        }
      } else {
        nextBlocks.push({ ...blk, items: validItems });
      }
      continue;
    }

    if (blk.kind === "cards") {
      // Sanitize optional image references on cards so invalid resourceIds or unverified URLs never leak
      const cleanedItems = blk.items.map((item) => {
        const nextItem: SlideCardItem = { ...item };
        if (nextItem.imageResourceId && !validAssetResourceIds.has(nextItem.imageResourceId)) {
          delete nextItem.imageResourceId;
        }
        if (
          nextItem.imageUrl &&
          (!isSafeExternalAssetUrl(nextItem.imageUrl) ||
            (verifiedImageUrls && !verifiedImageUrls.has(nextItem.imageUrl)))
        ) {
          delete nextItem.imageUrl;
          delete nextItem.imageSourceUrl;
        }
        return nextItem;
      });
      nextBlocks.push({ ...blk, items: cleanedItems });
      continue;
    }

    if (blk.kind === "visual-media" && blk.mediaKind === "image") {
      const hasValidRes = Boolean(blk.resourceId && validAssetResourceIds.has(blk.resourceId));
      const hasValidUrl = Boolean(
        blk.imageUrl &&
          isSafeExternalAssetUrl(blk.imageUrl) &&
          (!verifiedImageUrls || verifiedImageUrls.has(blk.imageUrl)),
      );
      if (!hasValidRes && !hasValidUrl) {
        issues.push({
          code: "INVALID_SOURCE_REF_PRUNED",
          slideId: slide.slideId,
          message: "Removed visual-media image block referencing an unknown resourceId or unverified imageUrl.",
          repaired: true,
        });
        continue;
      }
      const nextMedia = { ...blk };
      if (!hasValidRes) delete nextMedia.resourceId;
      if (!hasValidUrl) {
        delete nextMedia.imageUrl;
        delete nextMedia.imageSourceUrl;
      }
      nextBlocks.push(nextMedia);
      continue;
    }

    if (blk.kind === "visual-media" && blk.mediaKind === "chart") {
      const series = blk.series ?? [];
      // These results use the original caption refs. Rechecking after pruning could
      // turn an explicit wrong attribution into the supported no-ref path.
      const match = chartMatches[blockIndex];
      if (!match) throw new Error("Missing original chart source verification result");
      const structuralValid = match.matched || match.reason !== "invalid-structure";

      const ungroundedValues: number[] = [];
      if (structuralValid) {
        for (const s of series) {
          for (const val of s.values) {
            if (!isPlainNumberAllowed(val, allowedPlainNumbers)) ungroundedValues.push(val);
          }
        }
      }

      if (!match.matched) {
        chartRepaired = true;
        ungroundedChartNumbers += ungroundedValues.length;
        const explanation = !structuralValid
          ? "Chart data is incomplete: provide at least two categories with matching finite series."
          : "Chart source association is unverified. The source does not establish these categories, series, units and values together.";
        issues.push({
          code: "chart_gate_repaired",
          slideId: slide.slideId,
          message: `${explanation} (${match.reason})`,
          repaired: true,
        });
        if (blk.caption?.groundingWarning && blk.caption.groundingWarning !== explanation &&
          !groundingWarnings.some((warning) => warning.key === `overflow:chart:${blockIndex}:original:${blk.id}` &&
            warning.message === blk.caption?.groundingWarning)) {
          // A separate caption defect is a separate warning, not a second copy of
          // this chart warning. Preserve its complete bounded message and identity.
          groundingWarnings.push({
            key: `overflow:chart:${blockIndex}:${blk.id}`.slice(0, 160),
            message: blk.caption.groundingWarning,
            claimKey: getPitchGroundingClaimKey(blk.caption, "CHART"),
          });
        }
        let suffix = blockIndex + 1;
        let gapId = derivedBlockId(blk.id, `gap-${suffix}`);
        while (usedBlockIds.has(gapId)) gapId = derivedBlockId(blk.id, `gap-${++suffix}`);
        usedBlockIds.add(gapId);
        nextBlocks.push({
          kind: "callout",
          id: gapId,
          tone: "gap",
          label: structuralValid ? "Chart Source Verification Needed" : "Chart Data Verification Needed",
          content: {
            ...blk.caption,
            text: blk.caption?.text || explanation,
            epistemic: "placeholder",
            sourceRefs: blk.caption?.sourceRefs ?? [],
            groundingWarning: explanation,
            placeholderPrompt: "Add comparable numeric topic properties and use their exact categories, series and units.",
          },
        });
      } else {
        nextBlocks.push(blk);
      }
      continue;
    }

    if (blk.kind === "quote") {
      const hasVerbatim = blk.verbatim.trim().length > 0 && blk.attribution.trim().length > 0;
      const sanitizedCitationId =
        blk.citationId && !validCitationIds.has(blk.citationId)
          ? undefined
          : blk.citationId;
      // Older caller-provided contexts can still verify within individual lines;
      // never join separate citation fields into an invented continuous quote.
      const quoteTargetPassages = sanitizedCitationId
        ? ctx.quotePassagesByCitationId
          ? ctx.quotePassagesByCitationId.get(sanitizedCitationId) ?? []
          : (ctx.citationCorpusById.get(sanitizedCitationId) ?? "").split(/\r?\n/)
        : ctx.quotePassages ?? allowedCorpus.split(/\r?\n/);
      const verbatimGrounded = hasVerbatim && isQuoteGroundedInCorpus(blk.verbatim, quoteTargetPassages);
      if (blk.citationId && !sanitizedCitationId) {
        issues.push({
          code: "INVALID_SOURCE_REF_PRUNED",
          slideId: slide.slideId,
          message: `Pruned unknown quote citationId "${blk.citationId}".`,
          repaired: true,
        });
      }
      if (!hasVerbatim || !verbatimGrounded) {
        quoteRepaired = true;
        issues.push({
          code: "quote_gate_repaired",
          slideId: slide.slideId,
          message: !hasVerbatim
            ? "Repaired evidence-quote block missing verbatim quote or attribution."
            : "Repaired evidence-quote block whose verbatim quote was not grounded in source material.",
          repaired: true,
        });
        nextBlocks.push({
          kind: "callout",
          id: derivedBlockId(blk.id, "gap"),
          tone: "gap",
          label: "Source Quote Verification Needed",
          content: {
            text: blk.implication?.text || blk.verbatim.slice(0, 300) || "Attach verified verbatim quote",
            epistemic: "placeholder",
            sourceRefs: blk.implication?.sourceRefs ?? [],
            groundingWarning: "Verbatim quote could not be matched to mindmap or attached sources",
            placeholderPrompt: "Confirm exact verbatim quote and source locator before presenting",
          },
        });
      } else {
        const nextQuote = { ...blk };
        if (sanitizedCitationId) nextQuote.citationId = sanitizedCitationId;
        else delete nextQuote.citationId;
        nextBlocks.push(nextQuote);
      }
      continue;
    }

    nextBlocks.push(blk);
  }

  slide.blocks = nextBlocks;

  if (chartRepaired) {
    // Keep every neighboring block and the visible gap, even if an earlier block
    // already contains five bullets. Layout owns excerpts; repair must not discard
    // source content through the generic archetype-to-bullets fallback below.
    slide.archetype = "structured-list";
    delete slide.variant;
    return { ungroundedChartNumbers, chartRepaired };
  }

  // Slide-level archetype gate checks & clean downgrades
  if (slide.archetype === "quadrant-2x2") {
    const hasQuadrant = slide.blocks.some((b) => b.kind === "quadrant");
    if (!hasQuadrant) {
      const hasCards = slide.blocks.some((b) => b.kind === "cards" && b.items.length >= 2);
      slide.archetype = hasCards ? "bento-grid" : "structured-list";
      if (!hasCards) {
        slide.blocks = [blocksToFallbackBullets(slide.blocks, slide.slideId, slide.headline)];
      }
      if (!quadrantRepaired) {
        issues.push({
          code: "quadrant_gate_repaired",
          slideId: slide.slideId,
          message: `Repaired quadrant-2x2 without valid quadrant block to ${slide.archetype}.`,
          repaired: true,
        });
      }
      return { ungroundedChartNumbers };
    }
  }

  if (slide.archetype === "split-insight-visual") {
    const hasVisual = slide.blocks.some((b) => b.kind === "visual-media");
    if (!hasVisual) {
      slide.archetype = "structured-list";
      if (!slide.blocks.some((b) => b.kind === "bullets")) {
        slide.blocks = [blocksToFallbackBullets(slide.blocks, slide.slideId, slide.headline)];
      }
      if (!chartRepaired) {
        issues.push({
          code: "chart_gate_repaired",
          slideId: slide.slideId,
          message: "Repaired split-insight-visual missing valid visual-media block to structured-list.",
          repaired: true,
        });
      }
      return { ungroundedChartNumbers };
    }
  }

  if (slide.archetype === "evidence-quote") {
    const hasQuote = slide.blocks.some((b) => b.kind === "quote");
    if (!hasQuote) {
      slide.archetype = "structured-list";
      if (!slide.blocks.some((b) => b.kind === "bullets")) {
        slide.blocks = [blocksToFallbackBullets(slide.blocks, slide.slideId, slide.headline)];
      }
      if (!quoteRepaired) {
        issues.push({
          code: "quote_gate_repaired",
          slideId: slide.slideId,
          message: "Repaired evidence-quote missing valid quote block to structured-list.",
          repaired: true,
        });
      }
      return { ungroundedChartNumbers };
    }
  }

  if (slide.archetype === "kpi-scorecard") {
    const cards = slide.blocks.find((b) => b.kind === "cards");
    const metricCount = cards?.items.filter((it) => Boolean(it.metric?.value)).length ?? 0;
    if (!cards || cards.items.length < 2 || metricCount === 0) {
      slide.archetype = cards && cards.items.length >= 2 ? "bento-grid" : "structured-list";
      if (slide.archetype === "structured-list") {
        slide.blocks = [blocksToFallbackBullets(slide.blocks, slide.slideId, slide.headline)];
      }
      issues.push({
        code: "kpi_gate_repaired",
        slideId: slide.slideId,
        message: `Repaired kpi-scorecard without grounded metric cards to ${slide.archetype}.`,
        repaired: true,
      });
      return { ungroundedChartNumbers };
    }
  }

  if (slide.archetype === "executive-thesis") {
    const hasCalloutOrCards = slide.blocks.some(
      (b) => b.kind === "callout" || (b.kind === "cards" && b.items.length >= 1),
    );
    if (!hasCalloutOrCards) {
      slide.archetype = "structured-list";
      slide.blocks = [blocksToFallbackBullets(slide.blocks, slide.slideId, slide.headline)];
      issues.push({
        code: "ARCHETYPE_REPAIRED",
        slideId: slide.slideId,
        message: "Repaired executive-thesis missing thesis callout or pillar cards to structured-list.",
        repaired: true,
      });
      return { ungroundedChartNumbers };
    }
  }

  if (slide.archetype === "risk-action-plan") {
    const hasValidRiskTable = slide.blocks.some((b) => b.kind === "table" && b.columns.length >= 2 && b.rows.length > 0);
    const hasActionCalloutOrCards = slide.blocks.some(
      (b) => b.kind === "callout" || (b.kind === "cards" && b.items.length >= 1) || (b.kind === "bullets" && b.items.length >= 1),
    );
    if (!hasValidRiskTable && !hasActionCalloutOrCards) {
      slide.archetype = "structured-list";
      slide.blocks = [blocksToFallbackBullets(slide.blocks, slide.slideId, slide.headline)];
      issues.push({
        code: "ARCHETYPE_REPAIRED",
        slideId: slide.slideId,
        message: "Repaired risk-action-plan with empty table/actions to structured-list.",
        repaired: true,
      });
      return { ungroundedChartNumbers };
    }
  }

  if (slide.archetype === "comparison-matrix") {
    const table = slide.blocks.find((b) => b.kind === "table");
    if (!table || table.columns.length < 2 || table.rows.length === 0) {
      slide.archetype = "structured-list";
      slide.blocks = [blocksToFallbackBullets(slide.blocks, slide.slideId, slide.headline)];
      issues.push({
        code: "ARCHETYPE_REPAIRED",
        slideId: slide.slideId,
        message: "Repaired comparison-matrix with insufficient table dimensions to structured-list.",
        repaired: true,
      });
      return { ungroundedChartNumbers };
    }
  }

  if (slide.archetype === "timeline-roadmap") {
    const tl = slide.blocks.find((b) => b.kind === "timeline");
    if (!tl || tl.items.length < 2) {
      slide.archetype = "structured-list";
      slide.blocks = [blocksToFallbackBullets(slide.blocks, slide.slideId, slide.headline)];
      issues.push({
        code: "ARCHETYPE_REPAIRED",
        slideId: slide.slideId,
        message: "Repaired timeline-roadmap with <2 timeline milestones to structured-list.",
        repaired: true,
      });
      return { ungroundedChartNumbers };
    }
  }

  if (slide.archetype === "subtree-spotlight") {
    const hasDiagram = slide.blocks.some((b) => b.kind === "subtree-diagram");
    if (!hasDiagram) {
      slide.archetype = "structured-list";
      slide.blocks = [blocksToFallbackBullets(slide.blocks, slide.slideId, slide.headline)];
      issues.push({
        code: "ARCHETYPE_REPAIRED",
        slideId: slide.slideId,
        message: "Repaired subtree-spotlight missing subtree-diagram block to structured-list.",
        repaired: true,
      });
      return { ungroundedChartNumbers };
    }
  }

  if (slide.archetype === "bento-grid") {
    const cards = slide.blocks.find((b) => b.kind === "cards");
    if (!cards || cards.items.length < 2) {
      slide.archetype = "structured-list";
      slide.blocks = [blocksToFallbackBullets(slide.blocks, slide.slideId, slide.headline)];
      issues.push({
        code: "ARCHETYPE_REPAIRED",
        slideId: slide.slideId,
        message: "Repaired bento-grid with <2 cards to structured-list.",
        repaired: true,
      });
      return { ungroundedChartNumbers };
    }
  }

  if (
    slide.archetype !== "hero-cover" &&
    slide.archetype !== "section-divider" &&
    slide.blocks.length === 0
  ) {
    slide.archetype = "structured-list";
    slide.blocks = [blocksToFallbackBullets([], slide.slideId, slide.headline)];
    issues.push({
      code: "ARCHETYPE_REPAIRED",
      slideId: slide.slideId,
      message: "Added fallback structured-list block to empty content slide.",
      repaired: true,
    });
  }

  if (!allArchetypesSet.has(slide.archetype)) {
    slide.archetype = "structured-list";
    issues.push({
      code: "ARCHETYPE_REPAIRED",
      slideId: slide.slideId,
      message: "Mapped unsupported archetype to structured-list.",
      repaired: true,
    });
  }

  return { ungroundedChartNumbers };
}

/**
 * Verifies an array of `PitchQaItem` entries (pruning invalid sourceRefs and
 * downgrading ungrounded empirical numbers in `suggestedAnswer`).
 */
export function verifyPitchQaItems(
  qaItems: PitchQaItem[],
  digest: PitchSignalDigest,
  opts?: Pick<VerifyPitchOptions, "contextNotes" | "sourcePassages" | "groundingContext">,
): VerifyPitchQaResult {
  const ctx = opts?.groundingContext ?? buildPitchGroundingContext(digest, opts);
  const issues: PitchVerificationIssue[] = [];
  let ungroundedNumberCount = 0;

  const verified = qaItems.map((qa) => {
    const res = verifyGroundedText(
      qa.suggestedAnswer,
      ctx,
      qa.relatedSlideIds[0] ?? qa.id,
      issues,
    );
    ungroundedNumberCount += res.ungroundedCount;
    return {
      ...qa,
      suggestedAnswer: res.next,
    };
  });

  return { qaItems: verified, issues, ungroundedNumberCount };
}

/**
 * Stage 3 deterministic verifier for a single `PitchSlideV2` (Phase 2 + Wave 2 hardening).
 * Non-mutating: returns a verified & normalized clone plus structured issues.
 */
export function verifyPitchSlide(
  slide: PitchSlideV2,
  digest: PitchSignalDigest,
  opts?: VerifyPitchOptions,
): VerifyPitchSlideResult {
  const maxPerSlide = opts?.maxPlaceholdersPerSlide ?? DEFAULT_MAX_PLACEHOLDERS_PER_SLIDE;
  const clone: PitchSlideV2 = structuredClone(slide);
  const issues: PitchVerificationIssue[] = [];
  const groundingCtx = opts?.groundingContext ?? buildPitchGroundingContext(digest, opts);
  const { validTopicIds, allowedCorpus, rollupNumbers, allowedPlainNumbers } = groundingCtx;

  const groundingWarnings = (clone.groundingWarnings ?? []).filter((warning) => !warning.key.startsWith("surface:"));
  const preserveInvalidReference = (key: string, message: string) => {
    groundingWarnings.push({ key: `source:invalid:${key}`.slice(0, 160), message: message.slice(0, 240) });
  };

  // 1. Track the content's actual topic dependencies, not only generator-supplied
  // page metadata. Page anchors never replace claim-level refs or quote scopes.
  const validDependencies = new Set(collectPitchSlideSourceTopicIds(clone).filter((id) => validTopicIds.has(id)));
  // Block IDs are not unique in the persisted schema; preserve raw ordinal identity
  // before GroundedText reference pruning or any archetype repair.
  const chartMatches = clone.blocks.map((block, index) => {
    if (block.kind !== "visual-media" || block.mediaKind !== "chart") return undefined;
    const result = matchPitchChartSource(block, digest);
    if (result.matched) result.sourceTopicIds.forEach((id) => validDependencies.add(id));
    else if (block.caption?.groundingWarning) {
      // Reference checks below may replace a caption warning with a new one. Keep
      // the original defect as well when this chart will become a verification gap.
      groundingWarnings.push({
        key: `overflow:chart:${index}:original:${block.id}`,
        message: block.caption.groundingWarning,
        claimKey: getPitchGroundingClaimKey(block.caption, "CHART"),
      });
    }
    return result;
  });
  for (const tid of clone.sourceTopicIds ?? []) {
    if (!validTopicIds.has(tid)) {
      issues.push({
        code: "INVALID_SOURCE_REF_PRUNED",
        slideId: clone.slideId,
        message: `Removed unknown slide sourceTopicId "${tid}".`,
        repaired: true,
      });
      preserveInvalidReference(`topic:${tid}`, `Source topic "${tid}" could not be verified. Reconnect the slide to its original source.`);
    }
  }
  for (const block of clone.blocks) {
    if (block.kind === "quote" && block.citationId && !groundingCtx.validCitationIds.has(block.citationId)) {
      preserveInvalidReference(`quote:${block.id}`, `Quote citation "${block.citationId}" could not be verified. Confirm the original attribution.`);
    }
    if (block.kind === "subtree-diagram") {
      const missing = [block.rootTopicId, ...(block.highlightTopicIds ?? [])].filter((id) => !validTopicIds.has(id));
      if (missing.length) preserveInvalidReference(`diagram:${block.id}`, `Diagram source topic(s) could not be verified: ${missing.slice(0, 3).join(", ")}.`);
    }
  }
  const stampDependencies = () => {
    collectPitchSlideSourceTopicIds(clone).forEach((id) => { if (validTopicIds.has(id)) validDependencies.add(id); });
    if (getPitchGroundedTextEntries(clone).some(({ grounded }) => grounded.sourceRefs.some((ref) => ref.field === "relationship"))) {
      validDependencies.add(digest.rootTopicId);
    }
    const ids = [...validDependencies];
    clone.sourceTopicIds = ids.length > 40
      ? [digest.rootTopicId, ...ids.filter((id) => id !== digest.rootTopicId).slice(0, 39)]
      : ids;
    clone.sourceHashes = Object.fromEntries(clone.sourceTopicIds.filter((id) => digest.topicHashes[id]).map((id) => [id, digest.topicHashes[id]]));
  };
  stampDependencies();

  // 2. Verify all non-GroundedText surfaces (card metrics, card titles, bullet leads,
  //    quadrant axes/labels/item labels, subheadline, speakerNotes)
  let ungroundedNumberCount = 0;
  let totalGroundedClaims = 0;
  let placeholderClaims = 0;
  // Recheck visible/unstructured surfaces on every verification. Archived warnings
  // refer to content moved out of the layout and must survive notes truncation.
  const recordWarning = (key: string, message: string) => {
    groundingWarnings.push({ key: `surface:${key}`.slice(0, 160), message: message.slice(0, 240) });
  };

  const checkAuxiliaryText = (text: string | undefined, surfaceLabel: string, surfaceKey = surfaceLabel) => {
    if (!text?.trim()) return;
    const chk = verifyNumericGrounding(text, allowedCorpus, rollupNumbers);
    if (!chk.grounded) {
      ungroundedNumberCount += chk.flaggedTokens.length;
      issues.push({
        code: "UNGROUNDED_EMPIRICAL_NUMBER",
        slideId: clone.slideId,
        message: `Ungrounded figure(s) in ${surfaceLabel}: ${chk.flaggedTokens.join(", ")}.`,
        repaired: false,
      });
      const noteEntry = `Verify ${surfaceLabel} figure(s): ${chk.flaggedTokens.slice(0, 4).join(", ")}`.slice(0, 280);
      recordWarning(surfaceKey, noteEntry);
      if (clone.speakerNotes.caveatsAndSources.length < 10 && !clone.speakerNotes.caveatsAndSources.includes(noteEntry)) {
        clone.speakerNotes.caveatsAndSources.push(noteEntry);
      }
    }
  };

  for (const surface of getPitchTextSurfaceEntries(clone)) {
    if (surface.key !== "surface:headline") checkAuxiliaryText(surface.text, surface.label, surface.key.slice(8));
  }

  for (const blk of clone.blocks) {
    if (blk.kind === "cards") {
      for (const card of blk.items) {
        if (card.metric) {
          const metricText = [card.metric.value, card.metric.unit, card.metric.delta]
            .filter(Boolean)
            .join(" ");
          const check = verifyNumericGrounding(metricText, allowedCorpus, rollupNumbers);
          // When card body claims epistemic === "source" with explicit sourceRefs, also ensure
          // the cited source(s) actually support the card metric rather than borrowing from another branch.
          let scopedMetricFailed = false;
          let scopedMetricFlagged: string[] = [];
          if (
            check.grounded &&
            check.checkedTokens.length > 0 &&
            card.body.epistemic === "source" &&
            card.body.sourceRefs.length > 0
          ) {
            const scoped = buildScopedCorpusForRefs(card.body.sourceRefs, groundingCtx);
            if (scoped) {
              const scopedCheck = verifyNumericGrounding(
                metricText,
                scoped.corpus,
                scoped.allowRollups ? rollupNumbers : undefined,
              );
              if (!scopedCheck.grounded) {
                scopedMetricFailed = true;
                scopedMetricFlagged = scopedCheck.flaggedTokens;
              }
            }
          }
          // Also verify plain numeric metric values like `{ value: "42", unit: "million" }` or `"92"`
          // (Skip plain-number check when `metricText` already matched via canonical empirical grounding,
          // e.g. scale-equivalent `{ value: "1.5万" }` backed by `"15,000"` in corpus.)
          let plainNumericUngrounded = false;
          if (check.grounded && !scopedMetricFailed && check.checkedTokens.length === 0) {
            const plainNumMatch = card.metric.value.replace(/,/g, "").match(/-?\d+(?:\.\d+)?/);
            if (plainNumMatch) {
              const parsedVal = Number(plainNumMatch[0]);
              if (Number.isFinite(parsedVal) && !isPlainNumberAllowed(parsedVal, allowedPlainNumbers)) {
                plainNumericUngrounded = true;
              }
            }
          }

          if (!check.grounded || scopedMetricFailed || plainNumericUngrounded) {
            const flagged = !check.grounded
              ? check.flaggedTokens
              : scopedMetricFailed
                ? scopedMetricFlagged
                : [card.metric.value];
            ungroundedNumberCount += flagged.length;
            delete card.metric;
            card.body = {
              ...card.body,
              epistemic: "placeholder",
              groundingWarning: `Removed ungrounded card metric: ${flagged.join(", ")}`.slice(0, 240),
              placeholderPrompt: card.body.placeholderPrompt ?? `Add verified metric for "${card.title}"`.slice(0, 240),
            };
            issues.push({
              code: "UNGROUNDED_EMPIRICAL_NUMBER",
              slideId: clone.slideId,
              message: `Stripped ungrounded card metric "${metricText}" on card "${card.title}".`,
              repaired: true,
            });
          }
        }
      }
    }
  }

  // 3. Verify every GroundedText field across all blocks & footerTakeaway
  forEachGroundedInSlide(clone, (gt) => {
    totalGroundedClaims += 1;
    const { next, ungroundedCount } = verifyGroundedText(
      gt,
      groundingCtx,
      clone.slideId,
      issues,
    );
    ungroundedNumberCount += ungroundedCount;
    if (next.epistemic === "placeholder") placeholderClaims += 1;
    return next;
  });

  // 4. Verify headline numbers & title-body epistemic consistency
  const headlineNumCheck = verifyNumericGrounding(clone.headline, allowedCorpus, rollupNumbers);
  if (!headlineNumCheck.grounded) {
    ungroundedNumberCount += headlineNumCheck.flaggedTokens.length;
    if (clone.headlineEpistemic === "source") {
      clone.headlineEpistemic = "question";
      issues.push({
        code: "HEADLINE_EPISTEMIC_DOWNGRADED",
        slideId: clone.slideId,
        message: `Downgraded headline epistemic from "source" due to ungrounded figure(s): ${headlineNumCheck.flaggedTokens.join(", ")}.`,
        repaired: true,
      });
    }
    const noteEntry = `Verify headline figure(s): ${headlineNumCheck.flaggedTokens.join(", ")}`;
    recordWarning("headline", noteEntry);
    if (!clone.speakerNotes.caveatsAndSources.includes(noteEntry) && clone.speakerNotes.caveatsAndSources.length < 10) {
      clone.speakerNotes.caveatsAndSources.push(noteEntry);
    }
  }

  // Also downgrade headlineEpistemic if any auxiliary on-slide surface (e.g. subheadline, lead, chart) has ungrounded figures
  if (ungroundedNumberCount > 0 && clone.headlineEpistemic === "source") {
    clone.headlineEpistemic = "synthesis";
    issues.push({
      code: "HEADLINE_EPISTEMIC_DOWNGRADED",
      slideId: clone.slideId,
      message: "Downgraded headlineEpistemic from \"source\" due to ungrounded empirical figures on the slide.",
      repaired: true,
    });
  }

  if (
    totalGroundedClaims > 0 &&
    placeholderClaims / totalGroundedClaims > 0.5 &&
    clone.headlineEpistemic === "source"
  ) {
    clone.headlineEpistemic = "synthesis";
    issues.push({
      code: "HEADLINE_EPISTEMIC_DOWNGRADED",
      slideId: clone.slideId,
      message: `Downgraded headlineEpistemic from "source" to "synthesis" because ${placeholderClaims}/${totalGroundedClaims} blocks are placeholders.`,
      repaired: true,
    });
  }

  // 5. Hard Phase-1 + Phase-2 archetype gate repair (quadrant, chart, quote, kpi, risk, thesis, comparison, timeline, subtree, bento)
  const gateRes = repairArchetypeGates(
    clone,
    groundingCtx,
    digest,
    issues,
    chartMatches,
    groundingWarnings,
  );
  ungroundedNumberCount += gateRes.ungroundedChartNumbers;
  if (gateRes.chartRepaired && clone.headlineEpistemic === "source") {
    clone.headlineEpistemic = "synthesis";
    issues.push({
      code: "HEADLINE_EPISTEMIC_DOWNGRADED",
      slideId: clone.slideId,
      message: "Downgraded headlineEpistemic from \"source\" because the chart's source association or structure could not be verified.",
      repaired: true,
    });
  }

  // 6. Per-slide placeholder cap (<= 2 by default); NEVER re-promote verifier-demoted `groundingWarning` claims!
  let keptPlaceholders = 0;
  forEachGroundedInSlide(clone, (gt) => {
    if (gt.epistemic !== "placeholder") return gt;
    // Claims demoted with `groundingWarning` MUST remain `"placeholder"` so fabricated stats are never disguised as `"synthesis"`
    if (gt.groundingWarning) {
      keptPlaceholders += 1;
      return gt;
    }
    if (keptPlaceholders < maxPerSlide) {
      keptPlaceholders += 1;
      return gt;
    }
    const prepHint = gt.placeholderPrompt || gt.text;
    const caveat = `Prep check: ${prepHint}`.slice(0, 280);
    if (
      clone.speakerNotes.caveatsAndSources.length < 10 &&
      !clone.speakerNotes.caveatsAndSources.includes(caveat)
    ) {
      clone.speakerNotes.caveatsAndSources.push(caveat);
    }
    issues.push({
      code: "PLACEHOLDER_CAP_ENFORCED",
      slideId: clone.slideId,
      message: `Moved excess placeholder beyond per-slide cap (${maxPerSlide}) into speakerNotes.caveatsAndSources.`,
      repaired: true,
    });
    const { placeholderPrompt: _p, ...rest } = gt;
    return {
      ...rest,
      epistemic: "synthesis",
      groundingWarning: `Evidence still required: ${prepHint}`.slice(0, 240),
    };
  });

  // 7. Diagnose delivery density without persisting the layout's display excerpts.
  stampDependencies();
  clone.groundingWarnings = limitPitchGroundingWarnings(groundingWarnings);
  if (clone.groundingWarnings.length === 0) delete clone.groundingWarnings;
  const computed = computeSlideLayout(clone, getPresentationTheme());
  if (computed.overflowMovedToNotes) {
    issues.push({
      code: "DENSITY_OVERFLOW_MOVED",
      slideId: clone.slideId,
      message: "Delivery layout uses excerpts and derived speaker notes; verified source text remains editable.",
      repaired: true,
    });
  }

  return {
    slide: clone,
    issues,
    placeholderCount: keptPlaceholders,
    ungroundedNumberCount,
  };
}

/**
 * Stage 3 deterministic verifier for an entire `PitchDeckV2`.
 * Runs `verifyPitchSlide` on every slide, verifies `qaBrief` via `verifyPitchQaItems`,
 * enforces the deck-wide placeholder cap (`<= 4` benign placeholders), and runs
 * `@loomind/core`'s `optimizeDeckRhythm` to eliminate consecutive visual duplicates.
 */
export function verifyPitchDeck(
  deck: PitchDeckV2,
  digest: PitchSignalDigest,
  opts?: VerifyPitchOptions,
): VerifyPitchDeckResult {
  const maxPerSlide = opts?.maxPlaceholdersPerSlide ?? DEFAULT_MAX_PLACEHOLDERS_PER_SLIDE;
  const maxPerDeck = opts?.maxPlaceholdersPerDeck ?? DEFAULT_MAX_PLACEHOLDERS_PER_DECK;
  const groundingContext = opts?.groundingContext ?? buildPitchGroundingContext(digest, opts);

  const issues: PitchVerificationIssue[] = [];
  let totalPlaceholders = 0;
  let ungroundedNumberCount = 0;

  const verifiedSlides: PitchSlideV2[] = [];
  for (const slide of deck.slides) {
    const remainingBudget = Math.max(0, maxPerDeck - totalPlaceholders);
    const effectiveSlideCap = Math.min(maxPerSlide, remainingBudget);
    const res = verifyPitchSlide(slide, digest, {
      ...opts,
      groundingContext,
      maxPlaceholdersPerSlide: effectiveSlideCap,
      maxPlaceholdersPerDeck: maxPerDeck,
    });
    verifiedSlides.push(res.slide);
    issues.push(...res.issues);
    totalPlaceholders += res.placeholderCount;
    ungroundedNumberCount += res.ungroundedNumberCount;
  }

  const rhythmOptimizedSlides = optimizeDeckRhythm(
    verifiedSlides,
    deck.intent?.language ?? "zh",
    { insertSectionDivider: false },
  );

  let verifiedQa: PitchQaItem[] | undefined;
  if (deck.qaBrief?.length) {
    const qaRes = verifyPitchQaItems(deck.qaBrief, digest, {
      ...opts,
      groundingContext,
    });
    verifiedQa = qaRes.qaItems;
    issues.push(...qaRes.issues);
    ungroundedNumberCount += qaRes.ungroundedNumberCount;
  }

  const verifiedDeck: PitchDeckV2 = {
    ...deck,
    slides: rhythmOptimizedSlides,
    ...(verifiedQa ? { qaBrief: verifiedQa } : {}),
  };

  return {
    deck: verifiedDeck,
    issues,
    totalPlaceholders,
    ungroundedNumberCount,
    repairedCount: issues.filter((i) => i.repaired).length,
  };
}
