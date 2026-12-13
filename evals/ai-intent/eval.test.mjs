import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  aggregateIntentResults,
  buildRubricJudgePrompt,
  classifyIntentOffline,
  computeWeightedRubricScore,
  RUBRIC_DIMENSIONS,
  scoreGeneratedMindmap,
  scoreIntentPrediction,
  segmentSourcePassages,
  VALID_LANGUAGES,
  validateDataset,
} from "./scorer.mjs";
import { formatMarkdownReport, runEval, runLiveSample } from "./run.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const dataset = JSON.parse(readFileSync(resolve(__dirname, "dataset.json"), "utf8"));

test("golden dataset has >=80 unique bilingual samples evenly distributed across >=8 categories", () => {
  const res = validateDataset(dataset);
  assert.equal(res.valid, true, `Dataset errors:\n${res.errors.join("\n")}`);
  assert.ok(res.stats.total >= 80, `Expected >=80 samples, got ${res.stats.total}`);

  const categories = Object.keys(res.stats.byCategory);
  assert.ok(categories.length >= 8, `Expected >=8 categories, got ${categories.length}`);
  for (const [cat, count] of Object.entries(res.stats.byCategory)) {
    assert.ok(count >= 10, `Category "${cat}" should have >=10 samples, got ${count}`);
  }

  // Bilingual balance check (both zh and en >= 40% of dataset)
  const zhCount = res.stats.byLanguage.zh ?? 0;
  const enCount = res.stats.byLanguage.en ?? 0;
  assert.ok(zhCount >= 35, `Expected >=35 zh samples, got ${zhCount}`);
  assert.ok(enCount >= 35, `Expected >=35 en samples, got ${enCount}`);
});

test("validateDataset rejects malformed samples, unsupported languages, and duplicate IDs while accepting all 10 supported locales", () => {
  const bad = [
    { id: "dup", category: "execution_plan", language: "en", prompt: "Plan", expected: { inputKind: "topic_seed", goalArchetype: "execution_plan", allowedStructures: ["timeline"], expectedTier: "A", groundingPolicy: "none" } },
    { id: "dup", category: "unknown_cat", language: "xx-invalid", prompt: "", expected: { inputKind: "bad", goalArchetype: "bad", allowedStructures: [], expectedTier: "Z", groundingPolicy: "bad" } },
  ];
  const res = validateDataset(bad);
  assert.equal(res.valid, false);
  assert.ok(res.errors.some((e) => e.includes("duplicate id")));
  assert.ok(res.errors.some((e) => e.includes("invalid category")));
  assert.ok(res.errors.some((e) => e.includes("language must be one of")));

  const multilingual = VALID_LANGUAGES.map((lang, idx) => ({
    id: `lang-${idx}`,
    category: "execution_plan",
    language: lang,
    prompt: `Sample ${lang}`,
    expected: {
      inputKind: "topic_seed",
      goalArchetype: "execution_plan",
      allowedStructures: ["timeline"],
      expectedTier: "A",
      groundingPolicy: "none",
    },
  }));
  const multiRes = validateDataset(multilingual);
  assert.equal(multiRes.valid, true, multiRes.errors.join("\n"));
  assert.equal(Object.keys(multiRes.stats.byLanguage).length, 10);
});

test("segmentSourcePassages splits long documents into line-numbered locators capped at 24 passages", () => {
  const longText = Array.from({ length: 30 }, (_, i) => `Section ${i + 1}\nKey detail paragraph ${i + 1}.`).join("\n\n");
  const passages = segmentSourcePassages(longText);
  assert.equal(passages.length, 24);
  assert.equal(passages[0].locator, "L1-L2");
  assert.equal(passages[0].firstLine, 1);
  assert.equal(passages[0].lastLine, 2);
  assert.ok(passages.every((p) => p.sourceKind === "text" && p.text.length > 0));
});

test("offline reference intent classifier achieves >=90% accuracy across archetype, structure, tier, and grounding on golden dataset", () => {
  const results = dataset.map((sample) =>
    scoreIntentPrediction(
      sample,
      classifyIntentOffline({
        prompt: sample.prompt,
        rawSourceText: sample.rawSourceText,
        hasExistingMap: sample.category === "multi_turn_edit",
      }),
    ),
  );
  const summary = aggregateIntentResults(results);

  assert.ok(summary.inputKindAccuracyPct >= 90, `inputKind=${summary.inputKindAccuracyPct}%`);
  assert.ok(summary.archetypeAccuracyPct >= 90, `archetype=${summary.archetypeAccuracyPct}%`);
  assert.ok(summary.structureAccuracyPct >= 95, `structure=${summary.structureAccuracyPct}%`);
  assert.ok(summary.tierAccuracyPct >= 95, `tier=${summary.tierAccuracyPct}%`);
  assert.ok(summary.groundingAccuracyPct >= 90, `grounding=${summary.groundingAccuracyPct}%`);
  assert.equal(summary.passageSegmentationPct, 100);
});

test("scoreGeneratedMindmap enforces hard constraints, conciseness, filler blacklist, language, and zero-fabrication URLs", () => {
  const sample = dataset.find((s) => s.id === "adv-zh-01");
  assert.ok(sample);

  const goodMap = {
    recommendedStructure: "brace",
    root: {
      title: "Edge Computing Security",
      children: [
        { title: "Zero Trust Identity", citations: [{ sourceName: "NIST", url: "https://nist.gov/zt" }] },
        { title: "mTLS Transport" },
        { title: "Edge WAF Controls" },
        { title: "Runtime Isolation" },
      ],
    },
  };
  const goodScore = scoreGeneratedMindmap(sample, goodMap, { allowedUrls: ["https://nist.gov/zt"] });
  assert.equal(goodScore.passed, true, JSON.stringify(goodScore));

  // Fails when branch count is wrong, forbidden URL is fabricated, filler title appears, or language violates outputLanguage=en
  const badMap = {
    recommendedStructure: "fishbone",
    root: {
      title: "边缘计算安全综合分析",
      children: [
        { title: "其他事项", href: "javascript:alert(1)" },
        { title: "Fake Ref", citations: [{ sourceName: "Fabricated", url: "https://unverified.invalid/x" }] },
      ],
    },
  };
  const badScore = scoreGeneratedMindmap(sample, badMap, { allowedUrls: ["https://nist.gov/zt"] });
  assert.equal(badScore.passed, false);
  assert.equal(badScore.checks.branchCountOk, false);
  assert.equal(badScore.checks.structureOk, false);
  assert.equal(badScore.checks.mustIncludeOk, false);
  assert.equal(badScore.checks.fillerOk, false);
  assert.equal(badScore.checks.citationUrlsOk, false);
  assert.equal(badScore.checks.languageOk, false);
});

test("5-dimension rubric weights sum to 1.0 and judge prompt / weighted score helpers work deterministically", () => {
  const weightSum = RUBRIC_DIMENSIONS.reduce((acc, d) => acc + d.weight, 0);
  assert.ok(Math.abs(weightSum - 1.0) < 1e-9, `Expected rubric weights sum 1.0, got ${weightSum}`);

  const sample = dataset[0];
  const prompt = buildRubricJudgePrompt(sample, { root: { title: "Growth", children: [] } }, { tier: "B" });
  assert.ok(prompt.system.includes("intent_alignment"));
  assert.ok(prompt.user.includes(sample.id));

  const weighted = computeWeightedRubricScore({
    intent_alignment: 5,
    mece_clarity: 4,
    density_actionability: 4,
    visual_semantic_fit: 5,
    faithfulness_citations: 5,
  });
  assert.equal(weighted, 4.6);
});

test("runEval executes offline baseline end-to-end and formats both Markdown and JSON reports", async () => {
  const { report, formatted } = await runEval(["--adapter=baseline", "--format=markdown"]);
  assert.equal(report.mode, "offline-deterministic");
  assert.equal(report.adapter, "offline-reference-baseline");
  assert.ok(report.summary.total >= 80);
  assert.ok(formatted.includes("# Loomind AI Intent Eval Report"));
  assert.ok(formatted.includes("## Breakdown by Category"));

  const md = formatMarkdownReport(report);
  assert.equal(md, formatted);
});

test("runEval resolves built @loomind/ai dist directly via workspace core dist hook and enforces >=90% accuracy", async () => {
  const aiDist = resolve(__dirname, "../../packages/ai/dist/index.js");
  const coreDist = resolve(__dirname, "../../packages/core/dist/index.js");
  if (!existsSync(aiDist) || !existsSync(coreDist)) return;

  const { report } = await runEval(["--adapter=ai-dist", "--format=json"]);
  assert.equal(report.adapter, "@loomind/ai:inferQuickIntentHints");
  assert.equal(report.summary.total, dataset.length);
  assert.equal(report.summary.passageSegmentationPct, 100);
  assert.ok(report.summary.inputKindAccuracyPct >= 90, `ai-dist inputKind=${report.summary.inputKindAccuracyPct}%`);
  assert.ok(report.summary.archetypeAccuracyPct >= 90, `ai-dist archetype=${report.summary.archetypeAccuracyPct}%`);
  assert.ok(report.summary.structureAccuracyPct >= 95, `ai-dist structure=${report.summary.structureAccuracyPct}%`);
  assert.ok(report.summary.tierAccuracyPct >= 95, `ai-dist tier=${report.summary.tierAccuracyPct}%`);
  assert.ok(report.summary.groundingAccuracyPct >= 90, `ai-dist grounding=${report.summary.groundingAccuracyPct}%`);
});

test("runLiveSample sends Worker-compatible sourcePassages (.quote) + Origin header and extracts map_patch.partial + step search sources", async () => {
  const sample = dataset.find((s) => s.id === "adv-zh-01");
  assert.ok(sample);
  const sampleWithSource = { ...sample, rawSourceText: "Zero Trust Identity guidelines\n\nEdge WAF controls." };

  let capturedHeaders = null;
  let capturedBody = null;
  const mockFetch = async (_url, init) => {
    capturedHeaders = init.headers;
    capturedBody = JSON.parse(init.body);
    const sse = [
      `event: intent_spec\ndata: ${JSON.stringify({
        spec: {
          inputKind: sample.expected.inputKind,
          goalArchetype: sample.expected.goalArchetype,
          recommendedStructure: "brace",
          groundingPolicy: sample.expected.groundingPolicy,
        },
      })}\n\n`,
      `event: step\ndata: ${JSON.stringify({
        id: "search-1",
        phase: "search",
        title: "Web search",
        status: "done",
        sources: [{ title: "NIST", url: "https://nist.gov/zt" }],
      })}\n\n`,
      `event: map_patch\ndata: ${JSON.stringify({
        partial: {
          recommendedStructure: "brace",
          root: {
            title: "Edge Computing Security",
            children: [
              { title: "Zero Trust Identity", citations: [{ sourceName: "NIST", url: "https://nist.gov/zt" }] },
              { title: "mTLS Transport" },
              { title: "Edge WAF Controls" },
              { title: "Runtime Isolation" },
            ],
          },
        },
      })}\n\n`,
      `event: done\ndata: ${JSON.stringify({ summary: "OK", appliedCount: 5 })}\n\n`,
    ].join("");
    return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
  };

  const outcome = await runLiveSample(
    sampleWithSource,
    { EVAL_API_URL: "https://loomind.example/api/ai/stream" },
    mockFetch,
  );

  assert.equal(capturedHeaders.origin, "https://loomind.example");
  assert.ok(Array.isArray(capturedBody.sourcePassages) && capturedBody.sourcePassages.length > 0);
  assert.ok(capturedBody.sourcePassages.every((p) => typeof p.quote === "string" && p.quote.length > 0));
  assert.ok(outcome.mapScore, "map_patch.partial must populate mapScore");
  assert.equal(outcome.mapScore.passed, true, JSON.stringify(outcome.mapScore));
  assert.equal(outcome.mapScore.checks.citationUrlsOk, true);
  assert.equal(outcome.streamStatus.ok, true);
  assert.equal(outcome.intentScore.passed, true);
});

test("runLiveSample marks live sample failed when SSE emits event:error or omits done/map_patch on Tier A", async () => {
  const sample = dataset.find((s) => s.id === "adv-zh-01");
  assert.ok(sample);

  const errorFetch = async () => {
    const sse = [
      `event: intent_spec\ndata: ${JSON.stringify({
        spec: {
          inputKind: sample.expected.inputKind,
          goalArchetype: sample.expected.goalArchetype,
          recommendedStructure: "brace",
          groundingPolicy: sample.expected.groundingPolicy,
        },
      })}\n\n`,
      `event: error\ndata: ${JSON.stringify({ code: "UPSTREAM_ERROR", message: "Upstream model failed" })}\n\n`,
    ].join("");
    return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
  };

  const errOutcome = await runLiveSample(
    sample,
    { EVAL_API_URL: "https://loomind.example/api/ai/stream" },
    errorFetch,
  );
  assert.equal(errOutcome.streamStatus.ok, false);
  assert.equal(errOutcome.streamStatus.sseErrors.length, 1);
  assert.equal(errOutcome.intentScore.checks.streamOk, false);
  assert.equal(errOutcome.intentScore.passed, false);

  const noMapFetch = async () => {
    const sse = [
      `event: intent_spec\ndata: ${JSON.stringify({
        spec: {
          inputKind: sample.expected.inputKind,
          goalArchetype: sample.expected.goalArchetype,
          recommendedStructure: "brace",
          groundingPolicy: sample.expected.groundingPolicy,
        },
      })}\n\n`,
      `event: done\ndata: ${JSON.stringify({ summary: "Empty", appliedCount: 0 })}\n\n`,
    ].join("");
    return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
  };

  const noMapOutcome = await runLiveSample(
    sample,
    { EVAL_API_URL: "https://loomind.example/api/ai/stream" },
    noMapFetch,
  );
  assert.equal(noMapOutcome.streamStatus.ok, false);
  assert.equal(noMapOutcome.intentScore.passed, false);
});

test("built @loomind/ai dist verifies multilingual language matching, negative exclude constraints, and evaluateAndRepairGeneratedMap", async () => {
  const aiDist = resolve(__dirname, "../../packages/ai/dist/index.js");
  const coreDist = resolve(__dirname, "../../packages/core/dist/index.js");
  if (!existsSync(aiDist) || !existsSync(coreDist)) return;

  // Trigger the core dist resolve hook via runEval once, then import compiled @loomind/ai exports directly
  await runEval(["--adapter=ai-dist", "--limit=1", "--format=json"]);
  const aiMod = await import(new URL("../../packages/ai/dist/index.js", import.meta.url).href);

  // 1. Multilingual extraction + locale resolution across supported locales (ja, ko, ru, pt, zh-TW)
  const jaHints = aiMod.inferQuickIntentHints("マイクロサービスの障害復旧計画を日本語で作成して、レガシーバッチは除外", { locale: "ja" });
  assert.equal(jaHints.constraints.language, "Japanese");
  assert.equal(aiMod.resolveContentLocale({ topic: jaHints.topic, constraints: jaHints.constraints }, "en"), "ja");

  assert.equal(aiMod.extractExplicitLanguageConstraint("请用繁体中文整理台湾市场拓展计划"), "Traditional Chinese");
  assert.equal(aiMod.resolveContentLocale({ constraints: { language: "Traditional Chinese" } }, "en"), "zh-TW");
  assert.equal(aiMod.extractExplicitLanguageConstraint("Write a roadmap in Portuguese"), "Portuguese");
  assert.equal(aiMod.resolveContentLocale({ constraints: { language: "Portuguese" } }, "en"), "pt");
  assert.equal(aiMod.extractExplicitLanguageConstraint("Output in Russian"), "Russian");
  assert.equal(aiMod.resolveContentLocale({ constraints: { language: "Russian" } }, "en"), "ru");
  assert.equal(aiMod.resolveContentLocale({ constraints: { language: "Korean" } }, "en"), "ko");

  // 2. Negative constraints (`exclude`) extraction in ZH and EN
  const negEn = aiMod.extractDeterministicConstraints("Compare edge databases, must include latency and pricing, exclude blockchain and NFTs.");
  assert.ok(negEn.mustInclude?.includes("latency"));
  assert.ok(negEn.exclude?.includes("blockchain"));
  assert.ok(negEn.exclude?.includes("NFTs"));

  const negZh = aiMod.extractDeterministicConstraints("整理云原生架构方案，必须包含容灾与监控，不要包含区块链和元宇宙");
  assert.ok(negZh.mustInclude?.includes("容灾"));
  assert.ok(negZh.exclude?.includes("区块链"));
  assert.ok(negZh.exclude?.includes("元宇宙"));

  // 3. evaluateAndRepairGeneratedMap enforces multilingual matching AND negative exclude constraints
  const jaSpec = aiMod.MindmapIntentSpecSchema.parse({
    topic: "障害復旧計画",
    goalSummary: "マイクロサービス障害復旧計画",
    inputKind: "topic_seed",
    goalArchetype: "execution_plan",
    recommendedStructure: "timeline",
    granularity: "standard",
    audienceAndTone: { tone: "actionable" },
    groundingPolicy: "none",
    constraints: { language: "Japanese", exclude: ["Blockchain"] },
    ambiguity: { score: 0.2, assumptions: [] },
  });

  const violatingMap = {
    title: "Incident Recovery",
    root: {
      title: "Incident Recovery",
      children: [
        { title: "Detection and Triage" },
        { title: "Blockchain Audit Trail" },
      ],
    },
  };
  const badEval = aiMod.evaluateAndRepairGeneratedMap(violatingMap, jaSpec);
  assert.ok(badEval.report.issues.some((i) => i.code === "LANGUAGE_MISMATCH"));
  assert.ok(badEval.report.issues.some((i) => i.code === "EXCLUDED_TERM_PRESENT"));
  assert.ok(badEval.report.constraintCoverage.missing.includes("exclude:Blockchain"));

  const compliantMap = {
    title: "障害復旧計画",
    root: {
      title: "障害復旧計画",
      children: [
        { title: "検知とアラート対応" },
        { title: "ロールバック手順" },
      ],
    },
  };
  const goodEval = aiMod.evaluateAndRepairGeneratedMap(compliantMap, jaSpec);
  assert.equal(goodEval.report.issues.some((i) => i.code === "LANGUAGE_MISMATCH"), false);
  assert.equal(goodEval.report.issues.some((i) => i.code === "EXCLUDED_TERM_PRESENT"), false);
  assert.equal(goodEval.report.constraintCoverage.missing.length, 0);
});
