#!/usr/bin/env node
/**
 * Loomind AI Intent Accuracy Evaluation Runner
 *
 * Modes:
 *   1. Offline Deterministic Mode (default, zero network / zero API keys, CI-safe):
 *      - Automatically detects built `@loomind/ai` exports (`inferQuickIntentHints` / `extractSourcePassages`)
 *        when available, or runs against the deterministic offline reference adapter.
 *      - Scores all 80+ bilingual golden samples on input classification, goal archetype,
 *        structure recommendation, Tier A/B/C routing, grounding policy, and passage segmentation.
 *   2. Live / LLM-as-a-Judge Mode (`--live`):
 *      - Calls a configured `/api/ai/stream` endpoint (`EVAL_API_URL` + optional `EVAL_AUTH_COOKIE`)
 *        and optionally grades generated maps via an OpenAI-compatible Judge (`EVAL_JUDGE_URL`,
 *        `EVAL_JUDGE_API_KEY`, `EVAL_JUDGE_MODEL`) using the 5-dimension rubric.
 *
 * Usage:
 *   node evals/ai-intent/run.mjs [--format=markdown|json] [--out=<path>] [--category=<cat>] [--limit=<n>] [--strict]
 *   node evals/ai-intent/run.mjs --live [--limit=10] [--out=.tmp/eval-report.json]
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import * as nodeModule from "node:module";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  aggregateIntentResults,
  buildRubricJudgePrompt,
  classifyIntentOffline,
  computeWeightedRubricScore,
  RUBRIC_DIMENSIONS,
  scoreGeneratedMindmap,
  scoreIntentPrediction,
  segmentSourcePassages,
  validateDataset,
} from "./scorer.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATASET_PATH = resolve(__dirname, "dataset.json");
const AI_DIST_ENTRY = resolve(__dirname, "../../packages/ai/dist/index.js");
const CORE_DIST_DIR = resolve(__dirname, "../../packages/core/dist");

const CORE_DIST_SUBPATH_MAP = Object.freeze({
  "@loomind/core": resolve(CORE_DIST_DIR, "index.js"),
  "@loomind/core/ai-content-policy": resolve(CORE_DIST_DIR, "ai-content-policy.js"),
  "@loomind/core/i18n": resolve(CORE_DIST_DIR, "i18n.js"),
  "@loomind/core/model": resolve(CORE_DIST_DIR, "model/index.js"),
  "@loomind/core/loro": resolve(CORE_DIST_DIR, "store/loro-adapter.js"),
});

let coreDistHookInstalled = false;

/**
 * Registers a synchronous `node:module` resolve hook so importing compiled
 * `packages/ai/dist/index.js` directly from Node resolves workspace `@loomind/core`
 * specifiers to `packages/core/dist/*.js` instead of TypeScript `./src/*.ts` dev exports.
 */
function ensureCoreDistResolveHook() {
  if (coreDistHookInstalled) return true;
  if (typeof nodeModule.registerHooks !== "function") return false;
  if (!existsSync(CORE_DIST_SUBPATH_MAP["@loomind/core"])) return false;

  nodeModule.registerHooks({
    resolve(specifier, context, nextResolve) {
      const mapped = CORE_DIST_SUBPATH_MAP[specifier];
      if (mapped && existsSync(mapped)) {
        return {
          url: pathToFileURL(mapped).href,
          shortCircuit: true,
        };
      }
      return nextResolve(specifier, context);
    },
  });
  coreDistHookInstalled = true;
  return true;
}

function parseArgs(argv) {
  const opts = {
    live: false,
    strict: false,
    format: "markdown",
    out: null,
    category: null,
    limit: null,
    adapter: "auto", // auto | ai-dist | baseline
  };
  for (const arg of argv) {
    if (arg === "--live") opts.live = true;
    else if (arg === "--strict") opts.strict = true;
    else if (arg.startsWith("--format=")) opts.format = arg.slice("--format=".length);
    else if (arg.startsWith("--out=")) opts.out = arg.slice("--out=".length);
    else if (arg.startsWith("--category=")) opts.category = arg.slice("--category=".length);
    else if (arg.startsWith("--limit=")) opts.limit = Math.max(1, Number(arg.slice("--limit=".length)) || 1);
    else if (arg.startsWith("--adapter=")) opts.adapter = arg.slice("--adapter=".length);
  }
  return opts;
}

/**
 * Loads `@loomind/ai` built exports when present and compatible, falling back to the
 * deterministic offline reference classifier only when `--adapter=baseline` or dist is absent.
 */
async function loadOfflineAdapter(mode = "auto") {
  if (mode !== "baseline" && existsSync(AI_DIST_ENTRY)) {
    try {
      ensureCoreDistResolveHook();
      const mod = await import(pathToFileURL(AI_DIST_ENTRY).href);
      if (typeof mod.inferQuickIntentHints === "function") {
        const extractFn =
          typeof mod.extractSourcePassages === "function"
            ? mod.extractSourcePassages
            : segmentSourcePassages;
        return {
          name: "@loomind/ai:inferQuickIntentHints",
          predict(sample) {
            const rawSource = typeof sample.rawSourceText === "string" ? sample.rawSourceText.trim() : "";
            const passages = rawSource.length > 0 ? extractFn(rawSource) : [];
            const hasSourcePassages = passages.length > 0;
            const totalSourceChars =
              passages.reduce((sum, p) => sum + String(p.quote ?? p.text ?? "").length, 0) +
              sample.prompt.length;
            const isMapEdit = sample.category === "multi_turn_edit";

            const hints =
              mod.inferQuickIntentHints(sample.prompt, {
                hasSourcePassages,
                sourceChars: rawSource.length,
                hasExistingMap: isMapEdit,
                locale: sample.language === "en" ? "en" : "zh",
                ...(isMapEdit ? { hints: { inputKind: "map_edit" } } : {}),
              }) ?? {};

            // Derive Tier A / B / C using the exact same deterministic thresholds as Worker ai-intent-router.ts
            const ambiguityScore = typeof hints.ambiguityScore === "number" ? hints.ambiguityScore : 0.25;
            const tier =
              hints.routeTier ??
              hints.expectedTier ??
              hints.tier ??
              (totalSourceChars > 1_500 ? "C" : ambiguityScore >= 0.7 ? "B" : "A");

            return {
              inputKind: hints.inputKind ?? "topic_seed",
              goalArchetype: hints.goalArchetype ?? "knowledge_study",
              recommendedStructure: hints.recommendedStructure ?? "mindmap",
              tier,
              groundingPolicy: hints.groundingPolicy ?? "none",
              ambiguityScore,
              passages,
            };
          },
        };
      }
    } catch (err) {
      if (mode === "ai-dist") {
        throw new Error(
          `Failed to load compiled @loomind/ai dist (${AI_DIST_ENTRY}): ${err instanceof Error ? err.message : String(err)}`,
          { cause: err },
        );
      }
      // Fall back to reference baseline if dist is not built yet
    }
  } else if (mode === "ai-dist") {
    throw new Error(`Compiled @loomind/ai dist not found at ${AI_DIST_ENTRY}. Run "pnpm --filter @loomind/core build && pnpm --filter @loomind/ai build" first.`);
  }

  return {
    name: "offline-reference-baseline",
    predict(sample) {
      return classifyIntentOffline({
        prompt: sample.prompt,
        rawSourceText: sample.rawSourceText,
        hasExistingMap: sample.category === "multi_turn_edit",
      });
    },
  };
}

/**
 * Calls a live Loomind `/api/ai/stream` SSE endpoint and extracts `intent_spec`,
 * `clarify`, `outline_draft`, search `step` sources, and final `map_patch.partial` events.
 */
export async function runLiveSample(sample, env, fetchImpl = fetch) {
  const apiUrl = env.EVAL_API_URL;
  if (!apiUrl) {
    throw new Error("Live mode requires EVAL_API_URL (e.g. http://127.0.0.1:8787/api/ai/stream)");
  }
  const passages = sample.rawSourceText ? segmentSourcePassages(sample.rawSourceText) : undefined;
  const workerPassages = passages?.map((p) => ({
    id: p.id,
    sourceName: p.sourceName ?? "source.txt",
    sourceKind: p.sourceKind ?? "text",
    locator: p.locator,
    quote: p.quote ?? p.text,
  }));
  const parsedApiUrl = new URL(apiUrl);
  const headers = {
    "content-type": "application/json",
    origin: env.EVAL_ORIGIN ?? parsedApiUrl.origin,
  };
  if (env.EVAL_AUTH_COOKIE) headers.cookie = env.EVAL_AUTH_COOKIE;
  if (env.EVAL_AUTH_TOKEN) headers.authorization = `Bearer ${env.EVAL_AUTH_TOKEN}`;

  const timeoutMs = Number(env.EVAL_TIMEOUT_MS) > 0 ? Number(env.EVAL_TIMEOUT_MS) : 60_000;
  const response = await fetchImpl(apiUrl, {
    method: "POST",
    headers,
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      tier: "pro",
      intent: sample.category === "multi_turn_edit" ? "chat" : "generate_map",
      prompt: sample.prompt,
      ...(workerPassages?.length ? { sourcePassages: workerPassages } : {}),
    }),
  });
  if (!response.ok) {
    throw new Error(`Live API returned HTTP ${response.status} for sample ${sample.id}`);
  }
  const rawSse = await response.text();
  let intentSpec = null;
  let observedTier = "A";
  let lastMapPatch = null;
  let sawDone = false;
  let donePayload = null;
  const sseErrors = [];
  const allowedUrls = [];

  for (const block of rawSse.split(/\r?\n\r?\n/)) {
    let eventName = "";
    const dataLines = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("event:")) eventName = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
    }
    if (!eventName || dataLines.length === 0) continue;
    let payload;
    try {
      payload = JSON.parse(dataLines.join("\n"));
    } catch {
      continue;
    }
    if (eventName === "error") {
      sseErrors.push({
        code: typeof payload?.code === "string" ? payload.code : "UNKNOWN",
        message: typeof payload?.message === "string" ? payload.message : "Stream error",
      });
    }
    if (eventName === "done") {
      sawDone = true;
      donePayload = payload;
    }
    if (eventName === "intent_spec" && payload?.spec) intentSpec = payload.spec;
    if (eventName === "clarify") {
      observedTier = "B";
      if (payload?.spec) intentSpec = payload.spec;
    }
    if (eventName === "outline_draft") {
      observedTier = "C";
      if (payload?.spec) intentSpec = payload.spec;
    }
    if (eventName === "map_patch") {
      const partial = payload?.partial ?? payload?.map;
      if (partial && typeof partial === "object") lastMapPatch = partial;
    }
    if (eventName === "step" && payload?.phase === "search" && Array.isArray(payload?.sources)) {
      for (const s of payload.sources) {
        if (typeof s?.url === "string" && !allowedUrls.includes(s.url)) allowedUrls.push(s.url);
      }
    }
    if (eventName === "sources" && Array.isArray(payload?.sources)) {
      for (const s of payload.sources) {
        if (typeof s?.url === "string" && !allowedUrls.includes(s.url)) allowedUrls.push(s.url);
      }
    }
  }

  const prediction = {
    inputKind: intentSpec?.inputKind ?? "topic_seed",
    goalArchetype: intentSpec?.goalArchetype ?? "brainstorm_strategy",
    recommendedStructure:
      intentSpec?.recommendedStructure ?? lastMapPatch?.recommendedStructure ?? "mindmap",
    tier: observedTier,
    groundingPolicy: intentSpec?.groundingPolicy ?? "none",
    passages: passages ?? [],
  };

  const baseIntentScore = scoreIntentPrediction(sample, prediction);
  const expectsGeneratedMap =
    sample.category !== "multi_turn_edit" && sample.expected?.expectedTier === "A";
  const streamOk =
    sseErrors.length === 0 &&
    sawDone &&
    (!expectsGeneratedMap || Boolean(lastMapPatch));
  const intentScore = {
    ...baseIntentScore,
    checks: {
      ...baseIntentScore.checks,
      streamOk,
    },
    passed: baseIntentScore.passed && streamOk,
  };
  const mapScore = lastMapPatch
    ? scoreGeneratedMindmap(sample, lastMapPatch, { allowedUrls })
    : null;

  let judgeResult = null;
  if (lastMapPatch && env.EVAL_JUDGE_URL && env.EVAL_JUDGE_API_KEY) {
    const judgePrompt = buildRubricJudgePrompt(sample, lastMapPatch, prediction);
    const judgeResp = await fetchImpl(env.EVAL_JUDGE_URL, {
      method: "POST",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${env.EVAL_JUDGE_API_KEY}`,
      },
      body: JSON.stringify({
        model: env.EVAL_JUDGE_MODEL ?? "gpt-4.1-mini",
        temperature: 0,
        messages: [
          { role: "system", content: judgePrompt.system },
          { role: "user", content: judgePrompt.user },
        ],
      }),
    });
    if (judgeResp.ok) {
      const json = await judgeResp.json();
      const text = json?.choices?.[0]?.message?.content ?? "";
      const jsonMatch = /\{[\s\S]*\}/.exec(text);
      if (jsonMatch) {
        try {
          const parsed = JSON.parse(jsonMatch[0]);
          judgeResult = {
            scores: parsed.scores ?? {},
            weightedTotal: computeWeightedRubricScore(parsed.scores),
            critique: String(parsed.critique ?? ""),
          };
        } catch {
          // ignore malformed judge output
        }
      }
    }
  }

  return {
    intentScore,
    mapScore,
    judgeResult,
    streamStatus: {
      ok: streamOk,
      sawDone,
      sseErrors,
      ...(donePayload?.qualityPassed !== undefined ? { qualityPassed: donePayload.qualityPassed } : {}),
    },
  };
}

export function formatMarkdownReport(report) {
  const s = report.summary;
  const lines = [
    `# Loomind AI Intent Eval Report`,
    ``,
    `- **Mode**: \`${report.mode}\` (\`${report.adapter}\`)`,
    `- **Timestamp**: ${report.timestamp}`,
    `- **Samples Evaluated**: ${s.total}`,
    ``,
    `## Overall KPIs`,
    `| Metric | Score |`,
    `|---|---:|`,
    `| Exact All-Checks Pass Rate | **${s.exactPassRatePct}%** (${s.exactPassCount}/${s.total}) |`,
    `| Input Kind Accuracy | ${s.inputKindAccuracyPct}% |`,
    `| Goal Archetype Accuracy | ${s.archetypeAccuracyPct}% |`,
    `| Structure Fit Accuracy | ${s.structureAccuracyPct}% |`,
    `| Adaptive Tier (A/B/C) Accuracy | ${s.tierAccuracyPct}% |`,
    `| Grounding Policy Accuracy | ${s.groundingAccuracyPct}% |`,
    `| Source Passage Segmentation | ${s.passageSegmentationPct}% |`,
    ``,
    `## Breakdown by Category`,
    `| Category | Total | Exact Pass | Archetype | Structure | Tier |`,
    `|---|---:|---:|---:|---:|---:|`,
  ];

  for (const [cat, bucket] of Object.entries(s.byCategory)) {
    lines.push(
      `| \`${cat}\` | ${bucket.total} | ${bucket.passed}/${bucket.total} | ${bucket.archetypeHits}/${bucket.total} | ${bucket.structureHits}/${bucket.total} | ${bucket.tierHits}/${bucket.total} |`,
    );
  }

  const failures = report.results.filter((r) => !r.passed);
  if (failures.length > 0) {
    lines.push(``, `## Mismatches (${failures.length})`);
    for (const f of failures.slice(0, 20)) {
      const failedKeys = Object.entries(f.checks)
        .filter(([, ok]) => !ok)
        .map(([k]) => k)
        .join(", ");
      lines.push(
        `- \`${f.id}\` (${f.category}): failed [${failedKeys}] — expected \`${f.expected.goalArchetype}/${f.expected.expectedTier}/${f.expected.groundingPolicy}\`, got \`${f.predicted.goalArchetype}/${f.predicted.tier}/${f.predicted.groundingPolicy}\``,
      );
    }
  }

  if (report.liveRubricSummary) {
    lines.push(``, `## 5-Dimension Live Rubric Averages (1–5)`);
    lines.push(`| Dimension | Weight | Avg Score |`);
    lines.push(`|---|---:|---:|`);
    for (const dim of RUBRIC_DIMENSIONS) {
      lines.push(`| ${dim.name} (${dim.nameZh}) | ${dim.weight} | ${report.liveRubricSummary.byDimension[dim.id] ?? "N/A"} |`);
    }
    lines.push(``, `- **Overall Weighted Rubric Score**: **${report.liveRubricSummary.weightedAvg} / 5.00**`);
  }

  return `${lines.join("\n")}\n`;
}

export async function runEval(argv = process.argv.slice(2), env = process.env) {
  const opts = parseArgs(argv);
  const dataset = JSON.parse(readFileSync(DATASET_PATH, "utf8"));
  const validation = validateDataset(dataset);
  if (!validation.valid) {
    throw new Error(`Invalid golden dataset:\n- ${validation.errors.join("\n- ")}`);
  }

  let samples = dataset;
  if (opts.category) {
    samples = samples.filter((s) => s.category === opts.category);
  }
  if (opts.limit) {
    samples = samples.slice(0, opts.limit);
  }

  const timestamp = new Date().toISOString();
  let results = [];
  let adapterName;
  let liveRubricSummary = null;

  if (opts.live) {
    adapterName = `live:${env.EVAL_API_URL ?? "unconfigured"}`;
    const judgeSamples = [];
    for (const sample of samples) {
      const outcome = await runLiveSample(sample, env);
      results.push({
        ...outcome.intentScore,
        streamStatus: outcome.streamStatus,
        ...(outcome.mapScore ? { mapScore: outcome.mapScore } : {}),
        ...(outcome.judgeResult ? { judgeResult: outcome.judgeResult } : {}),
      });
      if (outcome.judgeResult) judgeSamples.push(outcome.judgeResult);
    }
    if (judgeSamples.length > 0) {
      const byDimension = {};
      for (const dim of RUBRIC_DIMENSIONS) {
        const vals = judgeSamples.map((j) => Number(j.scores?.[dim.id])).filter(Number.isFinite);
        byDimension[dim.id] = vals.length
          ? Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(2))
          : null;
      }
      const weightedAvg = Number(
        (judgeSamples.reduce((acc, j) => acc + j.weightedTotal, 0) / judgeSamples.length).toFixed(2),
      );
      liveRubricSummary = { gradedCount: judgeSamples.length, weightedAvg, byDimension };
    }
  } else {
    const adapter = await loadOfflineAdapter(opts.adapter);
    adapterName = adapter.name;
    results = samples.map((sample) => scoreIntentPrediction(sample, adapter.predict(sample)));
  }

  const summary = aggregateIntentResults(results);
  const report = {
    mode: opts.live ? "live" : "offline-deterministic",
    adapter: adapterName,
    timestamp,
    datasetStats: validation.stats,
    summary,
    ...(liveRubricSummary ? { liveRubricSummary } : {}),
    results,
  };

  const formatted = opts.format === "json" ? `${JSON.stringify(report, null, 2)}\n` : formatMarkdownReport(report);
  if (opts.out) {
    const outPath = resolve(process.cwd(), opts.out);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, formatted, "utf8");
  }

  return { report, formatted, opts };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runEval()
    .then(({ report, formatted, opts }) => {
      process.stdout.write(formatted);
      const liveStreamFailures = report.mode === "live"
        ? report.results.filter((r) => r.streamStatus && !r.streamStatus.ok).length
        : 0;
      if (
        opts.strict &&
        (liveStreamFailures > 0 ||
          report.summary.archetypeAccuracyPct < 90 ||
          report.summary.structureAccuracyPct < 90 ||
          report.summary.tierAccuracyPct < 90)
      ) {
        process.stderr.write(
          `\nStrict eval threshold failed: archetype=${report.summary.archetypeAccuracyPct}%, structure=${report.summary.structureAccuracyPct}%, tier=${report.summary.tierAccuracyPct}%${liveStreamFailures > 0 ? `, liveStreamFailures=${liveStreamFailures}` : ""}\n`,
        );
        process.exit(1);
      }
    })
    .catch((err) => {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    });
}
