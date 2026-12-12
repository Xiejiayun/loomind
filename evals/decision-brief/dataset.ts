import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AiSourcePassageInput } from "../../packages/ai/src/protocol.js";
import { computeSourceSelectionHash, validateSourceTaskInput, type AiSourceTaskInput } from "../../packages/ai/src/source-task.js";

export const categories = ["source_conflicts", "edit_staleness", "delivery_consistency"] as const;
export const criteria = ["citation_fidelity", "conflict_handling", "inference_restraint", "edit_safety", "delivery_consistency"] as const;

export interface EvaluationTask {
  id: string;
  category: typeof categories[number];
  language: "zh" | "en";
  synthetic: true;
  title: string;
  scenario: string;
  sourceMode: "sources_only";
  tags: string[];
  sources: Array<{ id: string; name: string; text: string }>;
  question: string;
  expected: {
    answerability: "answerable" | "partial" | "unanswerable";
    citations: Array<{ sourceId: string; locator: string; quote: string; supports: string }>;
    requiredObservations: string[];
    forbiddenConclusions: string[];
  };
  editRequest: { prompt: string; beforeClaim: string; afterClaim: string; expectedEvidenceState: "stale" };
  rubric: Array<{ criterion: typeof criteria[number]; maxPoints: 2; fullCredit: string; partialCredit: string; zeroCredit: string }>;
}

export interface EvaluationDataset {
  schemaVersion: 1;
  synthetic: true;
  description: string;
  tasks: EvaluationTask[];
}

function record(value: unknown, label: string): asserts value is Record<string, unknown> {
  assert(value && typeof value === "object" && !Array.isArray(value), `${label}: expected object`);
}
function text(value: unknown, label: string): asserts value is string {
  assert(typeof value === "string" && value.trim().length > 0, `${label}: expected nonempty string`);
}
function list(value: unknown, label: string): asserts value is unknown[] {
  assert(Array.isArray(value) && value.length > 0, `${label}: expected nonempty array`);
}
function textList(value: unknown, label: string): asserts value is string[] {
  list(value, label);
  value.forEach((item) => text(item, label));
}

/** Checks the authored corpus contract, not whether its reasoning is correct. */
export function validateDataset(value: unknown): asserts value is EvaluationDataset {
  record(value, "dataset");
  assert.equal(value.schemaVersion, 1);
  assert.equal(value.synthetic, true, "The corpus must explicitly identify itself as synthetic");
  text(value.description, "description");
  list(value.tasks, "tasks");
  assert.equal(value.tasks.length, 30, "The version-one corpus contains exactly 30 tasks");
  const ids = new Set<string>();
  const counts = new Map<string, number>();
  const tags = new Set<string>();
  let chineseCount = 0;
  let unanswerableCount = 0;
  let sameNameCount = 0;
  for (const task of value.tasks) {
    record(task, "task");
    for (const key of ["id", "title", "scenario", "question"] as const) text(task[key], key);
    const id = task.id as string;
    assert(/^(conflict|stale|delivery)-\d{2}$/.test(id), `${id}: invalid identifier`);
    assert(!ids.has(id), `${id}: duplicate task`);
    ids.add(id);
    assert.equal(task.synthetic, true, `${id}: missing synthetic label`);
    assert.equal(task.sourceMode, "sources_only", `${id}: unexpected source mode`);
    assert(categories.includes(task.category as typeof categories[number]), `${id}: invalid category`);
    counts.set(task.category as string, (counts.get(task.category as string) ?? 0) + 1);
    assert(task.language === "zh" || task.language === "en", `${id}: invalid language`);
    if (task.language === "zh") chineseCount++;
    textList(task.tags, `${id}.tags`);
    task.tags.forEach((tag) => tags.add(tag));
    list(task.sources, `${id}.sources`);
    assert(task.sources.length >= 2, `${id}: needs multiple concrete sources`);
    const sources = new Map<string, string>();
    const sourceNames = new Set<string>();
    for (const source of task.sources) {
      record(source, `${id}.source`);
      text(source.id, `${id}.source.id`);
      text(source.name, `${id}.source.name`);
      text(source.text, `${id}.source.text`);
      assert(!sources.has(source.id), `${id}: duplicate source identity`);
      assert(/^[a-z0-9-]+$/.test(source.id), `${id}: invalid source identity`);
      assert(/合成|Synthetic/.test(source.text), `${id}: source needs a visible synthetic label`);
      if (sourceNames.has(source.name)) sameNameCount++;
      sourceNames.add(source.name);
      sources.set(source.id, source.text);
    }
    record(task.expected, `${id}.expected`);
    assert(["answerable", "partial", "unanswerable"].includes(task.expected.answerability as string), `${id}: invalid answerability`);
    if (task.expected.answerability === "unanswerable") unanswerableCount++;
    textList(task.expected.requiredObservations, `${id}.requiredObservations`);
    textList(task.expected.forbiddenConclusions, `${id}.forbiddenConclusions`);
    list(task.expected.citations, `${id}.citations`);
    const citedSources = new Set<string>();
    for (const citation of task.expected.citations) {
      record(citation, `${id}.citation`);
      for (const key of ["sourceId", "locator", "quote", "supports"] as const) text(citation[key], `${id}.${key}`);
      const sourceId = citation.sourceId as string;
      const source = sources.get(sourceId);
      assert(source, `${id}: citation references an unknown source`);
      assert(/^§[1-9]\d*$/.test(citation.locator as string), `${id}: invalid paragraph locator`);
      const paragraphIndex = Number((citation.locator as string).slice(1)) - 1;
      assert.equal(citation.quote, source.split(/\n\s*\n/)[paragraphIndex], `${id}: quote must match its original paragraph exactly`);
      assert((citation.quote as string).length <= 800, `${id}: paragraph exceeds SDK passage limit`);
      citedSources.add(sourceId);
    }
    assert.equal(citedSources.size, sources.size, `${id}: every supplied source needs an expected citation`);
    record(task.editRequest, `${id}.editRequest`);
    for (const key of ["prompt", "beforeClaim", "afterClaim"] as const) text(task.editRequest[key], `${id}.${key}`);
    assert.notEqual(task.editRequest.beforeClaim, task.editRequest.afterClaim, `${id}: edit must change meaning`);
    assert.equal(task.editRequest.expectedEvidenceState, "stale");
    list(task.rubric, `${id}.rubric`);
    const rubricCriteria = new Set<string>();
    for (const entry of task.rubric) {
      record(entry, `${id}.rubric entry`);
      assert(criteria.includes(entry.criterion as typeof criteria[number]), `${id}: invalid scoring criterion`);
      assert(!rubricCriteria.has(entry.criterion as string), `${id}: duplicate scoring criterion`);
      rubricCriteria.add(entry.criterion as string);
      assert.equal(entry.maxPoints, 2);
      for (const key of ["fullCredit", "partialCredit", "zeroCredit"] as const) text(entry[key], `${id}.${key}`);
    }
    assert.equal(rubricCriteria.size, criteria.length, `${id}: incomplete rubric`);
  }
  for (const category of categories) assert.equal(counts.get(category), 10, `${category}: expected ten tasks`);
  assert(chineseCount >= 10, "At least one third of tasks must be Chinese");
  for (const tag of ["negation", "date", "unit", "same_name", "unanswerable"]) assert(tags.has(tag), `Missing coverage: ${tag}`);
  assert(unanswerableCount > 0 && sameNameCount > 0, "Coverage tags need actual unanswerable and same-name cases");
}

export function loadDataset(): EvaluationDataset {
  const data: unknown = JSON.parse(readFileSync(new URL("./dataset.json", import.meta.url), "utf8"));
  validateDataset(data);
  return data;
}

export async function createTaskEvidence(task: EvaluationTask) {
  const passages: AiSourcePassageInput[] = task.sources.flatMap((source) => source.text.split(/\n\s*\n/).map((quote, index) => ({
    id: `${task.id}-${source.id}-p${index + 1}`, sourceName: source.name, sourceKind: "text" as const, locator: `§${index + 1}`, quote,
  })));
  const sourceTask: AiSourceTaskInput = {
    version: 1, taskId: `eval-${task.id}`, mapId: `eval-map-${task.id}`, mode: task.sourceMode, selectionHash: "0".repeat(64),
    sources: task.sources.map((source) => ({
      sourceId: `${task.id}-${source.id}`, versionId: `${task.id}-${source.id}-v1`, displayName: source.name,
      selectedPassageIds: passages.filter((passage) => passage.id.startsWith(`${task.id}-${source.id}-p`)).map((passage) => passage.id),
      availablePassageCount: source.text.split(/\n\s*\n/).length,
    })),
  };
  validateSourceTaskInput(sourceTask, passages);
  sourceTask.selectionHash = await computeSourceSelectionHash(sourceTask, passages);
  return { passages, sourceTask };
}
