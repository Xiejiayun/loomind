# Decision brief offline evaluation

30 explicitly synthetic tasks (10 source conflicts, 10 edit staleness, 10 delivery consistency; 15 Chinese) and three authored SDK replays. No model calls, competitor measurements or human scores are included.

From the repository root:

```powershell
pnpm exec vitest run packages/editor/test/decision-brief-evaluation.test.ts
node evals/decision-brief/run.mjs
```

The second command exports draft, proposals, edits, stale evidence, frozen Memo/PPTX and native backups into a new `.tmp/decision-brief-evaluation-*` directory. The transport events are authored test fixtures; the SDK state transitions and exports are real. Final unsupported titles are deliberate failure stimuli and must not be used as recommendations.

See [the reproducibility and human evaluation guide](../../docs/DECISION_BRIEF_EVALUATION.md). Copy `human-records.blank.json` for future real runs; null scores mean unmeasured, not zero.
