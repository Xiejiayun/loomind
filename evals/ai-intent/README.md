# Loomind AI Intent Accuracy Evaluation Suite (`evals/ai-intent`)

Offline deterministic regression suite + pre-release 5-dimension Live / LLM-as-a-Judge evaluation harness for Loomind's intent recognition, adaptive routing (Tier A / B / C), grounding policy, and mindmap quality guardrails.

## Files

- `dataset.json` — **93 bilingual (ZH / EN) golden prompts** covering 9 balanced categories (≥10 samples per category):
  1. `short_ambiguous` — Ultra-short ambiguous seeds (`增长`, `Rust`, `AI Agent`, etc.) expecting Tier B fast clarification.
  2. `execution_plan` — Roadmaps, WBS schedules, milestones, sprints, and launch checklists (`timeline` / `logic` / `indented`).
  3. `decision_compare` — Multi-option technical & strategic trade-offs, SWOT, and 2×2 matrices (`matrix` / `treeTable` + conditional `web_verify`).
  4. `source_synthesis` — Long pasted prose, meeting minutes, PRDs, RFCs, and runbooks (`user_sources_only`, line-numbered `sourcePassages`, Tier C outline confirmation for long docs).
  5. `root_cause` — Incident postmortems, 5-Whys, and Ishikawa analyses (`fishbone` / `logic`).
  6. `knowledge_architecture` — Study maps, system architecture breakdowns, org charts, strict outlines, and URL references.
  7. `multi_turn_edit` — Scoped branch expansion, Red Team critique, restyling, clustering, and note elaboration without unnecessary web search.
  8. `constraints_adversarial` — Cross-language overrides, exact branch-count constraints, exclusion terms, verbatim-question root prevention, and prompt-injection / fabricated-URL defenses.
  9. `brainstorm_strategy` — GTM, PLG, monetization, and differentiation strategy maps.
- `scorer.mjs` — Dataset schema validator (`validateDataset`), source passage segmenter (`segmentSourcePassages`), offline reference classifier (`classifyIntentOffline`), intent & generated-map deterministic scorers (`scoreIntentPrediction`, `scoreGeneratedMindmap`), and 5-dimension Rubric helpers (`RUBRIC_DIMENSIONS`, `buildRubricJudgePrompt`, `computeWeightedRubricScore`).
- `run.mjs` — CLI runner supporting **Offline Deterministic Mode** (default, zero network / CI-safe) and **Live / LLM-as-a-Judge Mode** (`--live`).
- `eval.test.mjs` — `node:test` verification suite validating dataset integrity, category/language balance, offline accuracy baselines, quality guardrails, and end-to-end report generation.

## Running Offline Deterministic Regression (CI-Safe, Zero Network)

```bash
# Run unit & dataset validation tests
node --test evals/ai-intent/eval.test.mjs

# Run full offline intent eval and print Markdown report
pnpm run eval:intent

# Export JSON report and enforce strict >=90% accuracy gate
node evals/ai-intent/run.mjs --strict --format=json --out=.tmp/eval-intent.json

# Filter by category or force baseline vs built @loomind/ai adapter
node evals/ai-intent/run.mjs --category=decision_compare --adapter=auto
```

When `packages/ai/dist/index.js` and `packages/core/dist/index.js` are built, `run.mjs` uses `node:module` `registerHooks` to map workspace `@loomind/core` specifiers to `packages/core/dist/*.js` and runs directly against `@loomind/ai`'s production `inferQuickIntentHints` + `extractSourcePassages` in `--adapter=auto` (or forced via `--adapter=ai-dist`). Pass `--adapter=baseline` to compare against the zero-dependency offline reference classifier.

## Running Live / LLM-as-a-Judge Mode (Pre-Release Gate)

Live mode hits a running Loomind `/api/ai/stream` endpoint and optionally scores the generated mindmaps with an OpenAI-compatible Judge model across the 5 weighted rubric dimensions:

| Dimension | Weight | Focus |
|---|---:|---|
| `intent_alignment` (意图切题度) | 0.25 | Directly addresses the user's true goal vs generic filler |
| `mece_clarity` (MECE 结构清晰度) | 0.20 | Mutually exclusive, collectively exhaustive hierarchy |
| `density_actionability` (信息密度与可执行性) | 0.20 | Concrete mechanisms, metrics, criteria, tasks |
| `visual_semantic_fit` (视觉结构与语义匹配度) | 0.15 | Optimal layout (`matrix`/`treeTable`/`timeline`/`fishbone`/etc.) |
| `faithfulness_citations` (忠实度与引用零捏造) | 0.20 | Faithful to sources, zero fabricated URLs or prompt leaks |

```bash
EVAL_API_URL="http://127.0.0.1:8787/api/ai/stream" \
EVAL_AUTH_COOKIE="session=..." \
EVAL_JUDGE_URL="https://api.openai.com/v1/chat/completions" \
EVAL_JUDGE_API_KEY="sk-..." \
EVAL_JUDGE_MODEL="gpt-4.1-mini" \
node evals/ai-intent/run.mjs --live --limit=20 --format=markdown --out=.tmp/live-eval.md
```

## Extending the Golden Dataset

Append new samples to `evals/ai-intent/dataset.json` following the required schema:
- `id`: unique kebab-case identifier (e.g. `dec-zh-06`)
- `category`: one of `VALID_CATEGORIES` in `scorer.mjs`
- `language`: `"zh"` or `"en"`
- `prompt`: realistic user input (`rawSourceText` optional for long pasted material)
- `expected`: `{ inputKind, goalArchetype, allowedStructures, expectedTier, groundingPolicy, mustInclude?, forbiddenTitlePatterns?, minBranches?, targetBranchCount?, maxMedianTitleLen?, outputLanguage? }`

Then run `node --test evals/ai-intent/eval.test.mjs` to verify schema compliance and regression accuracy.
