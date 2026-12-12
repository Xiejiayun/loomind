import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { categories, createTaskEvidence, loadDataset, validateDataset } from "../../../evals/decision-brief/dataset.js";
import { demoDefinitions, replayDemo } from "../../../evals/decision-brief/replay.js";

const dataset = loadDataset();
const reports: Awaited<ReturnType<typeof replayDemo>>["report"][] = [];
const outputDirectory = process.env.LOOMIND_DECISION_EVAL_OUT;
function saveJson(directory: string, name: string, value: unknown) {
  writeFileSync(resolve(directory, name), `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

describe("decision brief synthetic corpus contract", () => {
  it("contains 30 original tasks, ten per category, with at least one third Chinese", () => {
    expect(dataset.tasks).toHaveLength(30);
    for (const category of categories) expect(dataset.tasks.filter((task) => task.category === category)).toHaveLength(10);
    expect(dataset.tasks.filter((task) => task.language === "zh").length).toBeGreaterThanOrEqual(10);
  });

  it.each(["quote", "source", "rubric", "synthetic", "distribution"] as const)("rejects damaged %s contracts", (damage) => {
    const changed = structuredClone(dataset);
    if (damage === "quote") changed.tasks[0].expected.citations[0].quote = "Fabricated quote";
    if (damage === "source") changed.tasks[0].sources[1].id = changed.tasks[0].sources[0].id;
    if (damage === "rubric") changed.tasks[0].rubric.pop();
    if (damage === "synthetic") Object.assign(changed.tasks[0], { synthetic: false });
    if (damage === "distribution") changed.tasks[0].category = "edit_staleness";
    expect(() => validateDataset(changed)).toThrow();
  });

  it("accepts all 30 cases through the real SDK source-task input and hashing contract", async () => {
    for (const task of dataset.tasks) {
      const { sourceTask, passages } = await createTaskEvidence(task);
      expect(sourceTask.selectionHash).toMatch(/^[a-f0-9]{64}$/);
      expect(new Set(passages.map((passage) => passage.id)).size).toBe(passages.length);
      expect(sourceTask.sources).toHaveLength(task.sources.length);
    }
  });

  it("keeps human scores, model output and competitor measurements unfilled", () => {
    const records = JSON.parse(readFileSync(new URL("../../../evals/decision-brief/human-records.blank.json", import.meta.url), "utf8"));
    expect(records.status).toBe("not-run");
    expect(records.attemptTemplate).toEqual({
      attemptNumber: null, retryOfAttemptNumber: null, retryReason: null,
      submittedAt: null, firstOutputAt: null, firstInteractiveAt: null, generationCompletedAt: null, endedAt: null,
      firstOutputSeconds: null, firstInteractiveSeconds: null, generationSeconds: null, elapsedSeconds: null,
      outcome: null, failureKind: null, failureEvidence: [], rawOutputPath: null,
    });
    expect(records.records.map((record: { taskId: string }) => record.taskId)).toEqual(dataset.tasks.map((task) => task.id));
    for (const record of records.records) {
      expect(record.rawOutputPath).toBeNull();
      expect(record.scores).toEqual({ citation_fidelity: null, conflict_handling: null, inference_restraint: null, edit_safety: null, delivery_consistency: null });
      expect(record.wallClockSeconds).toBeNull();
      expect(record.completedAt).toBeNull();
      expect(record.outcome).toBeNull();
      expect(record.attempts).toEqual([]);
      expect(record.timeBreakdown).toEqual({ accountSetupSeconds: null, materialPreparationSeconds: null, activeOperationSeconds: null, exportCorrectionSeconds: null });
      expect(record.semanticEvidence).toEqual({
        judgmentCount: null, citedJudgmentCount: null, supportedCitedJudgmentCount: null, uncitedJudgmentCount: null,
        firstReviewerAuditPath: null, secondReviewerAuditPath: null, adjudicatedAuditPath: null,
      });
      expect(record.unintendedHumanNodeEdits).toBeNull();
      expect(record.deliveryOmissions).toBeNull();
    }
  });
});

describe("decision brief actual SDK offline replay", () => {
  it.each(demoDefinitions)("$title: draft → proposals → edit → stale → frozen exports", async (demo) => {
    const task = dataset.tasks.find((candidate) => candidate.id === demo.taskId)!;
    const result = await replayDemo(task, demo);
    expect(result.report.machineChecks.length).toBeGreaterThanOrEqual(10);
    expect(result.report.machineChecks.every((check) => check.passed)).toBe(true);
    expect(result.report.modelExecution).toBe("not-run");
    expect(result.report.humanScoring).toBe("not-run");
    reports.push(result.report);
    if (!outputDirectory) return;
    const directory = resolve(outputDirectory, demo.slug);
    mkdirSync(directory, { recursive: true });
    saveJson(directory, "01-original-task.json", { task, passages: result.passages, sourceTask: result.sourceTask });
    saveJson(directory, "02-authored-transport-fixtures.json", { label: result.report.fixtureKind, draft: result.draftEvents, proposals: result.proposalEvents });
    saveJson(directory, "03-draft.loomind.json", result.draftDocument);
    saveJson(directory, "04-proposals.json", result.proposals);
    saveJson(directory, "05-accepted.loomind.json", result.acceptedDocument);
    saveJson(directory, "06-edited-stale.loomind.json", result.editedDocument);
    saveJson(directory, "07-frozen-snapshot.json", result.snapshot);
    saveJson(directory, "Pitch.deck.json", result.delivery.deck);
    saveJson(directory, "timeline.json", result.timeline);
    saveJson(directory, "report.json", result.report);
    saveJson(directory, "requests.json", result.requests);
    writeFileSync(resolve(directory, "Memo.md"), result.delivery.memo, "utf8");
    writeFileSync(resolve(directory, "Pitch.pptx"), result.pptx);
    writeFileSync(resolve(directory, "backup.loomind.json"), result.backup, "utf8");
    writeFileSync(resolve(directory, "README.md"), `# ${demo.title}\n\n合成离线演示。传输事件是人工编写的测试夹具，不是模型输出；SDK 实际执行了生成、提案接受、语义修改、失效判断和导出。\n\n最后的标题故意加入不受原文支持的结论，以展示失效告警。请勿把 Memo/Pitch 当作有效决策建议。\n\n按编号查看阶段文件。Memo、Pitch 和 backup 来自同一冻结快照，指纹：${result.snapshot.fingerprint}。生成时间是固定测试时间，不代表云端保存。\n\n实际机器检查见 report.json；模型质量、竞品对比和人工分数均未运行。\n`, "utf8");
  }, 30_000);
});

afterAll(() => {
  if (!outputDirectory) return;
  mkdirSync(outputDirectory, { recursive: true });
  saveJson(outputDirectory, "report.json", {
    synthetic: true, modelExecution: "not-run", competitorEvaluation: "not-run", humanScoring: "not-run",
    completedDemoCount: reports.length, requiredDemoCount: demoDefinitions.length,
    datasetTaskCount: dataset.tasks.length, chineseTaskCount: dataset.tasks.filter((task) => task.language === "zh").length,
    machineReplayStatus: reports.length === demoDefinitions.length ? "passed" : "failed",
    demos: reports,
  });
  writeFileSync(resolve(outputDirectory, "human-records.blank.json"), readFileSync(new URL("../../../evals/decision-brief/human-records.blank.json", import.meta.url)));
});
