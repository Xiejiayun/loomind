import { summarizePromptTopic } from "@loomind/core/ai-content-policy";
import { AI_LIMITS } from "./protocol.js";
import type { MindmapIntentSpec } from "./intent.js";
import type { AiMindmapStream, AiTopicNode, DeepPartial } from "./schema.js";

export type QualityIssueSeverity = "info" | "warning" | "error";

export interface QualityIssue {
  code:
    | "ROOT_QUESTION_COPIED"
    | "OVERLONG_TITLE_SPLIT"
    | "GENERIC_BOILERPLATE"
    | "BRANCH_COUNT_MISMATCH"
    | "MUST_INCLUDE_MISSING"
    | "EXCLUDED_TERM_PRESENT"
    | "TASKS_MISSING"
    | "LANGUAGE_MISMATCH"
    | "FABRICATED_CITATION_STRIPPED"
    | "UNVERIFIED_IMAGE_STRIPPED"
    | "SHALLOW_DEPTH"
    | "LOW_CONCRETENESS";
  severity: QualityIssueSeverity;
  message: string;
  repaired: boolean;
  path?: string;
}

export interface AiDiversityMetrics {
  richNodeCount: number;
  richNodeRatio: number;
  notesCount: number;
  propertiesCount: number;
  citationsCount: number;
  hybridStructureCount: number;
  hasCounterpointOrRisk: boolean;
  diversityScore: number;
  maxDepth: number;
  avgLeafDepth: number;
  concreteNodeCount: number;
  concreteNodeRatio: number;
}

export interface AiQualityReport {
  score: number;
  passed: boolean;
  totalNodes: number;
  branchCount: number;
  medianTitleLength: number;
  repairedCount: number;
  strippedCitationCount: number;
  boilerplateCount: number;
  diversityMetrics?: AiDiversityMetrics;
  constraintCoverage: {
    checked: number;
    satisfied: number;
    missing: string[];
  };
  issues: QualityIssue[];
}

export interface QualityRepairResult {
  repaired: DeepPartial<AiMindmapStream>;
  report: AiQualityReport;
}

const QUESTION_BOILERPLATE_RE = /^(?:请问|请帮我|帮我|帮忙|能不能|可以|麻烦|我想了解|我想问|please\s+|can\s+you\s+|could\s+you\s+|help\s+me\s+|how\s+(?:to|do\s+i|should\s+i)\s+|what\s+(?:is|are)\s+)/i;

const GENERIC_BOILERPLATE_PATTERNS: RegExp[] = [
  /^分支主题\s*\d+$/u,
  /^子主题\s*\d*$/u,
  /^(?:核心要素|关键要素|最佳实践|潜在挑战|其他事项|相关内容|注意事项|总结归纳)$/u,
  /^(?:key\s+elements?|core\s+scenarios?|best\s+practices?|other\s+aspects?|misc(?:ellaneous)?|general\s+overview|branch\s+\d+|subtopic\s*\d*)$/i,
  /^待补充|^TBD$|^TODO$/i,
];

const CJK_RE = /[\u3400-\u9fff]/u;
const KANA_RE = /[\u3040-\u30ff]/u;
const HANGUL_RE = /[\uac00-\ud7af\u1100-\u11ff]/u;
const CYRILLIC_RE = /[\u0400-\u04ff]/u;
const LATIN_WORD_RE = /[\p{Script=Latin}]{3,}/gu;
const CONCRETE_SIGNAL_RE = /(?:[¥$€£]\s?\d|\d+(?:\.\d+)?\s?(?:%|ms|s|min|mins|hr|hrs|km|cm|mm|GB|MB|KB|TB|USD|CNY|RMB|EUR|元|块|万|亿|小时|分钟|秒|公里|米|号线|站|折|倍)|(?<!第)\d+(?:\.\d+)?\s?(?:天|周|个月|年)|\b\d+(?:\.\d+)?\s?(?:days?|weeks?|months?|hours?|minutes?)\b|\b\d{1,2}:\d{2}\b|[<>≤≥]\s?\d+|\bv\d+(?:\.\d+)+|\b(?:19|20)\d{2}(?:年|[-/.]\d{1,2})?)/i;

interface ParsedAllowedUrl {
  origin: string;
  pathname: string;
  href: string;
}

function parseUrlForCheck(rawUrl: string): ParsedAllowedUrl | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    parsed.hash = "";
    const pathname = parsed.pathname.replace(/\/+$/, "") || "/";
    const href = parsed.href.replace(/\/+$/, "").toLowerCase();
    return {
      origin: parsed.origin.toLowerCase(),
      pathname: pathname.toLowerCase(),
      href,
    };
  } catch {
    return null;
  }
}

function isTrustedCitationUrl(
  candidate: ParsedAllowedUrl,
  allowedUrls: ReadonlyMap<string, ParsedAllowedUrl>,
): boolean {
  if (allowedUrls.has(candidate.href)) return true;
  for (const allowed of allowedUrls.values()) {
    if (candidate.origin !== allowed.origin) continue;
    // Allow exact path or strict subpath beneath an allowed URL on the exact same origin
    if (allowed.pathname === "/") return true;
    if (
      candidate.pathname === allowed.pathname ||
      candidate.pathname.startsWith(`${allowed.pathname}/`)
    ) {
      return true;
    }
  }
  return false;
}

function splitOverlongTitle(rawTitle: string): { shortTitle: string; overflow: string } | null {
  const title = rawTitle.trim();
  const isCjk = CJK_RE.test(title);
  const maxLen = isCjk ? 38 : 64;
  if (title.length <= maxLen) return null;

  // Prefer natural delimiters (: ： - — ( （ , ， ; ；)
  const sepMatch = title.match(/^(.{4,36}?)\s*[:：—–-]\s+(.+)$/u)
    ?? title.match(/^(.{4,34}?)[：:]\s*(.+)$/u)
    ?? title.match(/^(.{4,36}?)[，,;；]\s*(.+)$/u);

  if (sepMatch && sepMatch[1].trim().length >= 3 && sepMatch[2].trim().length >= 3) {
    return {
      shortTitle: sepMatch[1].trim().slice(0, maxLen),
      overflow: sepMatch[2].trim(),
    };
  }

  // Fallback split at a safe word boundary for Latin or character boundary for CJK
  let cut = maxLen;
  if (!isCjk) {
    const space = title.lastIndexOf(" ", maxLen);
    if (space >= 16) cut = space;
  }
  const head = title.slice(0, cut).trim().replace(/[，,、；;：:-]+$/u, "");
  const tail = title.slice(cut).trim();
  if (!head || !tail) return null;
  return { shortTitle: head, overflow: tail };
}

function isGenericBoilerplate(title: string): boolean {
  const trimmed = title.trim();
  if (!trimmed) return false;
  return GENERIC_BOILERPLATE_PATTERNS.some((re) => re.test(trimmed));
}

function checkLanguageMatch(titles: string[], expectedLanguage: string): boolean {
  if (titles.length === 0) return true;
  const sample = titles.join(" ");
  const lowerLang = expectedLanguage.trim().toLowerCase();
  if (
    lowerLang === "zh" ||
    lowerLang === "zh-tw" ||
    lowerLang.startsWith("zh-") ||
    lowerLang.includes("chinese") ||
    lowerLang.includes("中文") ||
    lowerLang.includes("mandarin") ||
    lowerLang.includes("汉语")
  ) {
    return CJK_RE.test(sample);
  }
  if (
    lowerLang === "ja" ||
    lowerLang.startsWith("ja-") ||
    lowerLang.includes("japanese") ||
    lowerLang.includes("日") ||
    lowerLang.includes("にほんご")
  ) {
    return KANA_RE.test(sample) || (CJK_RE.test(sample) && !HANGUL_RE.test(sample));
  }
  if (
    lowerLang === "ko" ||
    lowerLang.startsWith("ko-") ||
    lowerLang.includes("korean") ||
    lowerLang.includes("韩") ||
    lowerLang.includes("韓") ||
    lowerLang.includes("한국")
  ) {
    return HANGUL_RE.test(sample);
  }
  if (
    lowerLang === "ru" ||
    lowerLang.startsWith("ru-") ||
    lowerLang.includes("russian") ||
    lowerLang.includes("русск") ||
    lowerLang.includes("俄")
  ) {
    return CYRILLIC_RE.test(sample);
  }
  if (
    lowerLang === "en" ||
    lowerLang.startsWith("en-") ||
    lowerLang.includes("english") ||
    lowerLang.includes("英") ||
    lowerLang === "es" ||
    lowerLang.startsWith("es-") ||
    lowerLang.includes("spanish") ||
    lowerLang.includes("español") ||
    lowerLang.includes("西班牙") ||
    lowerLang.includes("西语") ||
    lowerLang === "fr" ||
    lowerLang.startsWith("fr-") ||
    lowerLang.includes("french") ||
    lowerLang.includes("français") ||
    lowerLang.includes("法语") ||
    lowerLang === "de" ||
    lowerLang.startsWith("de-") ||
    lowerLang.includes("german") ||
    lowerLang.includes("deutsch") ||
    lowerLang.includes("德语") ||
    lowerLang === "pt" ||
    lowerLang.startsWith("pt-") ||
    lowerLang.includes("portuguese") ||
    lowerLang.includes("português") ||
    lowerLang.includes("葡")
  ) {
    const latinWords = sample.match(LATIN_WORD_RE)?.length ?? 0;
    const cjkChars = (sample.match(/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/gu) ?? []).length;
    const cyrillicChars = (sample.match(/[\u0400-\u04ff]/gu) ?? []).length;
    return latinWords >= 3 && cjkChars < latinWords * 2 && cyrillicChars < latinWords * 2;
  }
  return true;
}

/**
 * Stage 3 deterministic quality guardrail & local auto-repair for `generate_map`
 * outputs. Validates and repairs:
 * 1. Verbatim long question copied into root/map title
 * 2. Overlong node titles (>38 CJK / >64 Latin chars) -> split into crisp title + subtitle/note
 * 3. Generic boilerplate titles detection
 * 4. Hard constraint coverage (target branch count, mustInclude terms, task requirement, language)
 * 5. Citation authenticity (strips any fabricated URL or unknown sourceId not grounded in search/passages)
 */
export function evaluateAndRepairGeneratedMap(
  partial: DeepPartial<AiMindmapStream> | undefined,
  intentSpec?: MindmapIntentSpec | null,
  groundingUrls?: readonly string[],
  sourcePassageIds?: readonly string[],
  groundingImageUrls?: readonly string[],
): QualityRepairResult {
  const clone: DeepPartial<AiMindmapStream> = partial ? structuredClone(partial) : {};
  const issues: QualityIssue[] = [];

  const allowedUrls = new Map<string, ParsedAllowedUrl>();
  for (const rawUrl of groundingUrls ?? []) {
    const parsed = parseUrlForCheck(rawUrl);
    if (parsed) {
      allowedUrls.set(parsed.href, parsed);
    }
  }
  const allowedImageUrls = new Set<string>();
  for (const rawImg of groundingImageUrls ?? []) {
    const parsed = parseUrlForCheck(rawImg);
    if (parsed) allowedImageUrls.add(parsed.href);
  }
  const allowedSourceIds = new Set<string>((sourcePassageIds ?? []).map((id) => id.trim()).filter(Boolean));

  let repairedCount = 0;
  let strippedCitationCount = 0;
  let boilerplateCount = 0;
  let totalNodes = 0;
  let hasAnyTask = false;
  let richNodeCount = 0;
  let notesCount = 0;
  let propertiesCount = 0;
  let citationsCount = 0;
  let hybridStructureCount = 0;
  let hasCounterpointOrRisk = false;
  let maxDepth = 0;
  let concreteNodeCount = 0;
  const leafDepths: number[] = [];
  const titleLengths: number[] = [];
  const allTextFragments: string[] = [];
  const allTitles: string[] = [];

  // 1. Root title check: never leave raw long conversational question verbatim
  if (clone.root?.title) {
    const rootTitle = clone.root.title.trim();
    const looksLikeRawQuestion =
      (rootTitle.length > 26 && /[?？]$/.test(rootTitle)) ||
      (rootTitle.length > 22 && QUESTION_BOILERPLATE_RE.test(rootTitle));

    if (looksLikeRawQuestion) {
      const condensed = intentSpec?.topic?.trim() && intentSpec.topic.trim().length <= 40 && !/[?？]$/.test(intentSpec.topic.trim())
        ? intentSpec.topic.trim()
        : summarizePromptTopic(rootTitle, rootTitle.slice(0, 32));
      if (condensed && condensed !== rootTitle) {
        clone.root.title = condensed;
        if (!clone.title || clone.title.trim() === rootTitle) {
          clone.title = condensed;
        }
        repairedCount += 1;
        issues.push({
          code: "ROOT_QUESTION_COPIED",
          severity: "warning",
          message: `Condensed verbose root question into topic "${condensed}".`,
          repaired: true,
          path: "0",
        });
      }
    }
  }

  // 2. Walk every node for title length repair, boilerplate detection, citation verification, and text collection
  const walk = (node: DeepPartial<AiTopicNode> | undefined, path: string, depth: number) => {
    if (!node || typeof node !== "object") return;
    totalNodes += 1;
    if (depth > maxDepth) maxDepth = depth;

    if (typeof node.title === "string" && node.title.trim()) {
      const cleanTitle = node.title.trim();
      const split = depth > 0 ? splitOverlongTitle(cleanTitle) : null;
      if (split) {
        node.title = split.shortTitle;
        if (!node.subtitle && split.overflow.length <= AI_LIMITS.MAX_SUBTITLE_CHARS) {
          node.subtitle = split.overflow;
        } else {
          node.note = node.note
            ? `${split.overflow}\n\n${node.note}`.slice(0, AI_LIMITS.MAX_NOTE_CHARS)
            : split.overflow;
        }
        repairedCount += 1;
        issues.push({
          code: "OVERLONG_TITLE_SPLIT",
          severity: "info",
          message: `Split overlong title at ${path} into crisp title + detail.`,
          repaired: true,
          path,
        });
      }

      const finalTitle = (node.title ?? cleanTitle).trim();
      titleLengths.push(finalTitle.length);
      allTitles.push(finalTitle);
      allTextFragments.push(finalTitle);

      if (depth > 0 && isGenericBoilerplate(finalTitle)) {
        boilerplateCount += 1;
        issues.push({
          code: "GENERIC_BOILERPLATE",
          severity: "warning",
          message: `Generic placeholder title detected at ${path}: "${finalTitle}".`,
          repaired: false,
          path,
        });
      }
    }

    if (typeof node.subtitle === "string") allTextFragments.push(node.subtitle);
    if (typeof node.note === "string") allTextFragments.push(node.note);
    if (typeof node.callout === "string") allTextFragments.push(node.callout);
    if (Array.isArray(node.properties)) {
      for (const prop of node.properties) {
        if (prop?.key) allTextFragments.push(prop.key);
        if (prop?.value) allTextFragments.push(prop.value);
      }
    }
    if (node.task) hasAnyTask = true;
    const hasNote = typeof node.note === "string" && node.note.trim().length > 0;
    const hasProps = Array.isArray(node.properties) && node.properties.length > 0;
    const hasCallout = typeof node.callout === "string" && node.callout.trim().length > 0;
    const hasMarkers = Array.isArray(node.markers) && node.markers.length > 0;
    if (hasNote) notesCount += 1;
    if (hasProps) propertiesCount += 1;
    if (depth >= 1 && typeof node.structure === "string" && node.structure.trim().length > 0) {
      hybridStructureCount += 1;
    }
    if (depth >= 1 && (hasNote || hasProps || hasCallout || hasMarkers || Boolean(node.task))) {
      richNodeCount += 1;
    }
    if (depth >= 1) {
      const nodeTitleText = typeof node.title === "string" ? node.title.trim() : "";
      const nodeSubtitleText = typeof node.subtitle === "string" ? node.subtitle.trim() : "";
      const nodeNoteText = typeof node.note === "string" ? node.note.trim() : "";
      const hasConcreteDetail =
        hasProps ||
        hasCallout ||
        Boolean(node.task) ||
        nodeNoteText.length >= 40 ||
        nodeSubtitleText.length >= 12 ||
        CONCRETE_SIGNAL_RE.test(nodeTitleText) ||
        CONCRETE_SIGNAL_RE.test(nodeSubtitleText);
      if (hasConcreteDetail) concreteNodeCount += 1;
    }
    if (
      depth >= 1 &&
      typeof node.title === "string" &&
      /(?:风险|反方|盲点|争议|失败|局限|误区|陷阱|挑战|质疑|边界|risk|pitfall|trade-?off|counter|contrarian|blind\s*spot|failure|caveat|limitation|anti-?pattern)/i.test(node.title)
    ) {
      hasCounterpointOrRisk = true;
    }

    // 5b. Image authenticity guardrail — only keep verified image URLs returned by image search
    if (node.image && typeof node.image === "object") {
      const imgUrl = typeof node.image.url === "string" ? node.image.url.trim() : "";
      const parsedImg = imgUrl ? parseUrlForCheck(imgUrl) : null;
      const imageTrusted =
        parsedImg !== null &&
        /^https:\/\//i.test(imgUrl) &&
        allowedImageUrls.has(parsedImg.href);
      if (!imageTrusted) {
        delete node.image;
        repairedCount += 1;
        issues.push({
          code: "UNVERIFIED_IMAGE_STRIPPED",
          severity: "warning",
          message: `Stripped unverified image URL at ${path}: ${imgUrl.slice(0, 80)}`,
          repaired: true,
          path,
        });
      }
    }

    // 5. Citation authenticity guardrail — NEVER allow fabricated URLs
    if (Array.isArray(node.citations) && node.citations.length > 0) {
      const kept: typeof node.citations = [];
      for (const cit of node.citations) {
        if (!cit || typeof cit !== "object") continue;
        const url = typeof cit.url === "string" && cit.url.trim() ? cit.url.trim() : undefined;
        const citId = typeof cit.id === "string" ? cit.id.trim() : "";

        if (url) {
          const parsedUrl = parseUrlForCheck(url);
          const urlTrusted = parsedUrl !== null && isTrustedCitationUrl(parsedUrl, allowedUrls);
          if (!urlTrusted) {
            strippedCitationCount += 1;
            repairedCount += 1;
            issues.push({
              code: "FABRICATED_CITATION_STRIPPED",
              severity: "warning",
              message: `Stripped unverified citation URL at ${path}: ${url.slice(0, 80)}`,
              repaired: true,
              path,
            });
            // Keep citation only if its sourceId is in user passages (with URL stripped)
            if (citId && allowedSourceIds.has(citId)) {
              const { url: _dropped, ...rest } = cit;
              kept.push(rest);
            }
            continue;
          }
          kept.push(cit);
        } else if (cit.sourceKind === "web" || cit.sourceKind === "search") {
          // Web/search citation MUST carry either a verified URL or a verified user sourcePassage ID
          if (citId && allowedSourceIds.has(citId)) {
            kept.push(cit);
          } else {
            strippedCitationCount += 1;
            repairedCount += 1;
            issues.push({
              code: "FABRICATED_CITATION_STRIPPED",
              severity: "warning",
              message: `Stripped ungrounded web/search citation missing verified URL at ${path}.`,
              repaired: true,
              path,
            });
          }
        } else {
          // Text/PDF citation: require matching user sourcePassage ID (strip fabricated citations when no pool or unknown/missing ID)
          if (allowedSourceIds.size === 0 || !citId || !allowedSourceIds.has(citId)) {
            strippedCitationCount += 1;
            repairedCount += 1;
            issues.push({
              code: "FABRICATED_CITATION_STRIPPED",
              severity: "warning",
              message: `Stripped ungrounded source passage citation "${citId || "(missing id)"}" at ${path}.`,
              repaired: true,
              path,
            });
            continue;
          }
          kept.push(cit);
        }
      }

      if (kept.length > 0) {
        node.citations = kept;
        citationsCount += kept.length;
      } else {
        // Explicitly set empty citations and downgrade origin to "ai" so downstream
        // stream-patcher reconciliation clears any previously applied fabricated citations.
        node.citations = [];
        if (node.origin === "source" || node.origin === undefined) {
          node.origin = "ai";
        }
      }
    }

    const validChildren = Array.isArray(node.children)
      ? node.children.filter((c): c is DeepPartial<AiTopicNode> => Boolean(c && typeof c === "object"))
      : [];
    if (validChildren.length > 0) {
      for (let i = 0; i < validChildren.length; i++) {
        walk(validChildren[i], `${path}-${i}`, depth + 1);
      }
    } else if (depth >= 1) {
      leafDepths.push(depth);
    }
  };

  if (clone.root) {
    walk(clone.root, "0", 0);
  }

  const branchCount = Array.isArray(clone.root?.children)
    ? clone.root.children.filter((c) => Boolean(c && c.title)).length
    : 0;

  // 4. Hard constraints coverage audit
  let checkedConstraints = 0;
  let satisfiedConstraints = 0;
  const missingConstraints: string[] = [];
  const fullTextLower = allTextFragments.join("\n").toLowerCase();

  if (intentSpec?.constraints) {
    const c = intentSpec.constraints;
    if (typeof c.targetBranchCount === "number") {
      checkedConstraints += 1;
      if (branchCount === c.targetBranchCount) {
        satisfiedConstraints += 1;
      } else {
        missingConstraints.push(`branches=${c.targetBranchCount} (got ${branchCount})`);
        issues.push({
          code: "BRANCH_COUNT_MISMATCH",
          severity: "warning",
          message: `Expected ${c.targetBranchCount} main branches, got ${branchCount}.`,
          repaired: false,
        });
      }
    }
    if (c.mustInclude && c.mustInclude.length > 0) {
      for (const term of c.mustInclude) {
        checkedConstraints += 1;
        if (fullTextLower.includes(term.toLowerCase())) {
          satisfiedConstraints += 1;
        } else {
          missingConstraints.push(`mustInclude:${term}`);
          issues.push({
            code: "MUST_INCLUDE_MISSING",
            severity: "warning",
            message: `Requested topic "${term}" was not explicitly covered.`,
            repaired: false,
          });
        }
      }
    }
    if (c.exclude && c.exclude.length > 0) {
      for (const term of c.exclude) {
        checkedConstraints += 1;
        if (!fullTextLower.includes(term.toLowerCase())) {
          satisfiedConstraints += 1;
        } else {
          missingConstraints.push(`exclude:${term}`);
          issues.push({
            code: "EXCLUDED_TERM_PRESENT",
            severity: "warning",
            message: `Excluded topic "${term}" appeared in generated map.`,
            repaired: false,
          });
        }
      }
    }
    if (c.includeTasks) {
      checkedConstraints += 1;
      if (hasAnyTask) {
        satisfiedConstraints += 1;
      } else {
        missingConstraints.push("includeTasks");
        issues.push({
          code: "TASKS_MISSING",
          severity: "warning",
          message: "Actionable tasks were requested but no task items were emitted.",
          repaired: false,
        });
      }
    }
    if (c.language) {
      checkedConstraints += 1;
      if (checkLanguageMatch(allTitles, c.language)) {
        satisfiedConstraints += 1;
      } else {
        missingConstraints.push(`language:${c.language}`);
        issues.push({
          code: "LANGUAGE_MISMATCH",
          severity: "warning",
          message: `Requested output language "${c.language}" may not match generated titles.`,
          repaired: false,
        });
      }
    }
  }

  // Compute median title length
  titleLengths.sort((a, b) => a - b);
  const medianTitleLength =
    titleLengths.length === 0
      ? 0
      : titleLengths.length % 2 === 1
        ? titleLengths[Math.floor(titleLengths.length / 2)]
        : Math.round((titleLengths[titleLengths.length / 2 - 1] + titleLengths[titleLengths.length / 2]) / 2);

  // Compute quality score (0..100)
  let score = 100;
  score -= boilerplateCount * 8;
  score -= missingConstraints.length * 10;
  score -= strippedCitationCount * 4;
  if (totalNodes < 4) score -= 20;
  if (medianTitleLength > 36) score -= 8;
  score = Math.max(0, Math.min(100, score));

  const passed = score >= 70 && missingConstraints.length <= 1;

  const nonRootNodes = Math.max(1, totalNodes - 1);
  const richNodeRatio = Math.round((richNodeCount / nonRootNodes) * 100) / 100;
  const concreteNodeRatio = Math.round((concreteNodeCount / nonRootNodes) * 100) / 100;
  const avgLeafDepth =
    leafDepths.length === 0
      ? 0
      : Math.round((leafDepths.reduce((sum, d) => sum + d, 0) / leafDepths.length) * 100) / 100;

  if (intentSpec?.granularity !== "executive" && totalNodes >= 6 && maxDepth < 2) {
    issues.push({
      code: "SHALLOW_DEPTH",
      severity: "info",
      message: `Generated map is flat (maxDepth=${maxDepth}, totalNodes=${totalNodes}); consider expanding major branches into deeper subtopics.`,
      repaired: false,
    });
  }
  if (intentSpec?.granularity !== "executive" && totalNodes >= 8 && concreteNodeRatio < 0.25) {
    issues.push({
      code: "LOW_CONCRETENESS",
      severity: "info",
      message: `Only ${Math.round(concreteNodeRatio * 100)}% of nodes carry concrete details (metrics, properties, notes, callouts, or substantive subtitles).`,
      repaired: false,
    });
  }

  const diversityScore = Math.min(
    100,
    Math.round(
      Math.min(30, richNodeRatio * 60) +
      Math.min(18, notesCount * 6) +
      Math.min(14, propertiesCount * 5) +
      Math.min(10, citationsCount * 3) +
      Math.min(10, hybridStructureCount * 10) +
      Math.min(10, Math.max(0, maxDepth - 1) * 5) +
      (hasCounterpointOrRisk ? 8 : 0),
    ),
  );

  return {
    repaired: clone,
    report: {
      score,
      passed,
      totalNodes,
      branchCount,
      medianTitleLength,
      repairedCount,
      strippedCitationCount,
      boilerplateCount,
      diversityMetrics: {
        richNodeCount,
        richNodeRatio,
        notesCount,
        propertiesCount,
        citationsCount,
        hybridStructureCount,
        hasCounterpointOrRisk,
        diversityScore,
        maxDepth,
        avgLeafDepth,
        concreteNodeCount,
        concreteNodeRatio,
      },
      constraintCoverage: {
        checked: checkedConstraints,
        satisfied: satisfiedConstraints,
        missing: missingConstraints,
      },
      issues,
    },
  };
}
