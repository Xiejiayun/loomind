import React from "react";
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  AlertTriangle,
  Globe,
  GripVertical,
  Loader2,
  Play,
  Sparkles,
  Square,
  Trash2,
  Zap,
} from "lucide-react";
import {
  ALL_SLIDE_ARCHETYPES,
  type PitchDensity,
  type PitchGroundingMode,
  type PitchIntentConfig,
  type PitchOutline,
  type PitchOutlineSlide,
  type PitchScenario,
  type PitchSignalDigest,
  type SlideArchetype,
} from "@loomind/core";
import { useEditorI18n } from "../i18n.js";

// ============================================================================
// StoryboardPanel: Setup & Storyboard Checkpoint Mode for Pitch Studio
// Includes scenario pills, audience/density controls, Sparse-Map Context Booster,
// instant Offline Smart Compile, AI Storyboard generation, @dnd-kit/sortable
// reordering, inline gap filler, and streaming Deck generation controls.
// ============================================================================

const SCENARIOS: readonly PitchScenario[] = [
  "executive_briefing",
  "decision_review",
  "investor_pitch",
  "product_launch",
  "project_review",
  "teaching_explainer",
];

const DENSITIES: readonly PitchDensity[] = [
  "concise_exec",
  "balanced",
  "detailed_readahead",
];

const GROUNDING_MODES: readonly PitchGroundingMode[] = [
  "map_only",
  "with_sources",
  "opt_in_web",
];

export interface StoryboardPanelProps {
  digest: PitchSignalDigest;
  intent: PitchIntentConfig;
  onIntentChange: (next: PitchIntentConfig) => void;
  contextBooster: string;
  onContextBoosterChange: (next: string) => void;
  outline: PitchOutline | null;
  onOutlineChange: (next: PitchOutline | null) => void;
  gapFills: Record<number, string>;
  onGapFillChange: (index: number, value: string) => void;
  hasAi: boolean;
  readOnly: boolean;
  isDark: boolean;
  outlineLoading: boolean;
  deckStreaming: boolean;
  streamProgress: { done: number; total: number };
  aiError: string | null;
  onSmartCompile: () => void;
  onGenerateStoryboard: () => void;
  onGenerateDeck: () => void;
  onStopGenerating: () => void;
}

interface SortableOutlineCardProps {
  item: PitchOutlineSlide;
  index: number;
  readOnly: boolean;
  isDark: boolean;
  archetypeNames: Record<string, string>;
  reorderLabel: string;
  removeLabel: string;
  onUpdate: (patch: Partial<PitchOutlineSlide>) => void;
  onDelete: () => void;
}

const SortableOutlineCard: React.FC<SortableOutlineCardProps> = ({
  item,
  index,
  readOnly,
  isDark,
  archetypeNames,
  reorderLabel,
  removeLabel,
  onUpdate,
  onDelete,
}) => {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: item.slideId,
    disabled: readOnly,
  });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.55 : 1,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`flex items-start gap-2.5 rounded-xl border p-3 transition ${
        isDark
          ? "border-white/10 bg-white/[0.04] hover:border-white/20"
          : "border-slate-200 bg-white hover:border-slate-300 shadow-2xs"
      }`}
    >
      {!readOnly && (
        <button
          type="button"
          {...attributes}
          {...listeners}
          aria-label={reorderLabel}
          title={reorderLabel}
          className="mt-1 cursor-grab rounded p-1 opacity-50 hover:bg-black/10 hover:opacity-100 active:cursor-grabbing"
        >
          <GripVertical className="h-4 w-4" />
        </button>
      )}

      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-md bg-indigo-500/15 px-1.5 py-0.5 font-mono text-[10.5px] font-bold text-indigo-500">
            {String(index + 1).padStart(2, "0")}
          </span>
          <span className="rounded-full border border-current/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide opacity-75">
            {item.scqaStage}
          </span>
          <select
            disabled={readOnly}
            value={item.archetype}
            onChange={(e) => onUpdate({ archetype: e.target.value as SlideArchetype })}
            className={`rounded-md border px-2 py-0.5 text-[11px] font-medium outline-none ${
              isDark
                ? "border-white/15 bg-slate-900 text-slate-100"
                : "border-slate-200 bg-slate-50 text-slate-800"
            }`}
          >
            {ALL_SLIDE_ARCHETYPES.map((arch) => (
              <option key={arch} value={arch}>
                {archetypeNames[arch] ?? arch}
              </option>
            ))}
          </select>
        </div>

        <input
          type="text"
          disabled={readOnly}
          value={item.headline}
          onChange={(e) => onUpdate({ headline: e.target.value })}
          className={`w-full rounded-md border border-transparent px-1.5 py-0.5 text-sm font-bold outline-none focus:border-indigo-400 ${
            isDark ? "bg-transparent text-white" : "bg-transparent text-slate-900"
          }`}
        />

        <input
          type="text"
          disabled={readOnly}
          value={item.objective}
          onChange={(e) => onUpdate({ objective: e.target.value })}
          className={`w-full rounded-md border border-transparent px-1.5 py-0.5 text-xs opacity-75 outline-none focus:border-indigo-400 ${
            isDark ? "bg-transparent text-slate-200" : "bg-transparent text-slate-700"
          }`}
        />

        {item.missingEvidence && item.missingEvidence.length > 0 && (
          <div className="flex flex-wrap gap-1.5 pt-1">
            {item.missingEvidence.map((gap, gi) => (
              <span
                key={gi}
                className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10.5px] font-medium text-amber-600 dark:text-amber-300"
              >
                <AlertTriangle className="h-3 w-3" /> {gap}
              </span>
            ))}
          </div>
        )}
      </div>

      {!readOnly && (
        <button
          type="button"
          onClick={onDelete}
          aria-label={removeLabel}
          title={removeLabel}
          className="mt-1 rounded p-1.5 opacity-50 hover:bg-red-500/15 hover:text-red-500 hover:opacity-100"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
};

export const StoryboardPanel: React.FC<StoryboardPanelProps> = ({
  digest,
  intent,
  onIntentChange,
  contextBooster,
  onContextBoosterChange,
  outline,
  onOutlineChange,
  gapFills,
  onGapFillChange,
  hasAi,
  readOnly,
  isDark,
  outlineLoading,
  deckStreaming,
  streamProgress,
  aiError,
  onSmartCompile,
  onGenerateStoryboard,
  onGenerateDeck,
  onStopGenerating,
}) => {
  const { t } = useEditorI18n();
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 6 },
    }),
  );

  const isSparse = digest.topology.signalDensity === "sparse";
  const allGaps = [
    ...(outline?.detectedGaps ?? []),
    ...digest.gaps.map((g) => g.summary),
  ].filter((v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx);

  const handleDragEnd = (event: DragEndEvent) => {
    if (!outline || readOnly) return;
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIdx = outline.slides.findIndex((s) => s.slideId === active.id);
    const newIdx = outline.slides.findIndex((s) => s.slideId === over.id);
    if (oldIdx < 0 || newIdx < 0) return;
    const reordered = arrayMove(outline.slides, oldIdx, newIdx).map((sl, i) => ({
      ...sl,
      order: i,
    }));
    onOutlineChange({ ...outline, slides: reordered });
  };

  return (
    <div className="mx-auto flex h-full w-full max-w-5xl flex-col gap-5 overflow-y-auto px-5 py-6 sm:px-8">
      {/* Signal Digest Banner */}
      <div
        className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-xs ${
          isDark
            ? "border-white/10 bg-white/[0.04] text-slate-200"
            : "border-slate-200 bg-white text-slate-700 shadow-2xs"
        }`}
      >
        <div className="font-medium">
          {t.pitch.signalSummary(
            digest.topology.nodeCount,
            digest.topology.branchCount,
            digest.topology.signalDensity,
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onSmartCompile}
            disabled={outlineLoading || deckStreaming}
            className="inline-flex items-center gap-1.5 rounded-full border border-current/20 px-3.5 py-1.5 text-xs font-semibold transition hover:bg-black/5 disabled:opacity-50 dark:hover:bg-white/10"
          >
            <Zap className="h-3.5 w-3.5 text-amber-500" />
            {t.pitch.smartCompileBtn}
          </button>
          {hasAi && !readOnly && (
            <button
              type="button"
              onClick={onGenerateStoryboard}
              disabled={outlineLoading || deckStreaming}
              className="inline-flex items-center gap-1.5 rounded-full bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-500 disabled:cursor-wait disabled:opacity-60"
            >
              {outlineLoading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              {outlineLoading ? t.pitch.aiGeneratingStoryboard : t.pitch.aiStoryboardBtn}
            </button>
          )}
        </div>
      </div>

      {aiError && (
        <div
          role="alert"
          className="rounded-xl border border-red-400/40 bg-red-500/10 px-4 py-2.5 text-xs text-red-600 dark:text-red-300"
        >
          {aiError}
        </div>
      )}

      {/* Intent Controls Grid */}
      <div
        className={`grid grid-cols-1 gap-4 rounded-2xl border p-4 md:grid-cols-2 ${
          isDark
            ? "border-white/10 bg-white/[0.03]"
            : "border-slate-200 bg-white shadow-2xs"
        }`}
      >
        {/* Scenario Pills */}
        <div className="md:col-span-2">
          <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide opacity-65">
            {t.pitch.scenarioHeading}
          </div>
          <div className="flex flex-wrap gap-2">
            {SCENARIOS.map((sc) => {
              const active = intent.scenario === sc;
              return (
                <button
                  key={sc}
                  type="button"
                  disabled={readOnly}
                  onClick={() => onIntentChange({ ...intent, scenario: sc })}
                  className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
                    active
                      ? "border-indigo-500 bg-indigo-600 text-white shadow-xs"
                      : isDark
                        ? "border-white/15 bg-white/5 text-slate-200 hover:bg-white/10"
                        : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                  }`}
                >
                  {t.pitch.scenarios[sc] ?? sc}
                </button>
              );
            })}
          </div>
        </div>

        {/* Audience */}
        <div>
          <label className="mb-1 block text-[11px] font-semibold opacity-70">
            {t.pitch.audienceLabel}
          </label>
          <input
            type="text"
            disabled={readOnly}
            value={intent.audience ?? ""}
            onChange={(e) => onIntentChange({ ...intent, audience: e.target.value })}
            placeholder={t.pitch.audiencePlaceholder}
            className={`w-full rounded-xl border px-3 py-2 text-xs outline-none focus:border-indigo-500 ${
              isDark
                ? "border-white/15 bg-slate-900/70 text-white"
                : "border-slate-200 bg-slate-50 text-slate-900"
            }`}
          />
        </div>

        {/* Density */}
        <div>
          <div className="mb-1 text-[11px] font-semibold opacity-70">{t.pitch.densityLabel}</div>
          <div className="grid grid-cols-3 gap-1.5">
            {DENSITIES.map((d) => {
              const active = intent.density === d;
              return (
                <button
                  key={d}
                  type="button"
                  disabled={readOnly}
                  onClick={() => onIntentChange({ ...intent, density: d })}
                  className={`rounded-xl border px-2.5 py-2 text-xs font-semibold transition ${
                    active
                      ? "border-indigo-500 bg-indigo-500/15 text-indigo-600 dark:text-indigo-300"
                      : isDark
                        ? "border-white/10 bg-white/5 text-slate-300 hover:bg-white/10"
                        : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                  }`}
                >
                  {t.pitch.densities[d] ?? d}
                </button>
              );
            })}
          </div>
        </div>

        {/* Web Search & Image Grounding Mode */}
        {hasAi && (
          <div className="md:col-span-2">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold opacity-75">
                <Globe className="h-3.5 w-3.5 text-indigo-500" />
                {t.pitch.groundingModeLabel}
              </span>
              {intent.groundingMode === "opt_in_web" && (
                <span className="text-[10.5px] font-medium text-indigo-500">
                  {t.pitch.groundingOptInWebHint}
                </span>
              )}
            </div>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
              {GROUNDING_MODES.map((gm) => {
                const active = intent.groundingMode === gm;
                return (
                  <button
                    key={gm}
                    type="button"
                    disabled={readOnly}
                    onClick={() => onIntentChange({ ...intent, groundingMode: gm })}
                    className={`rounded-xl border px-3 py-2 text-left text-xs font-semibold transition ${
                      active
                        ? "border-indigo-500 bg-indigo-500/15 text-indigo-600 dark:text-indigo-300"
                        : isDark
                          ? "border-white/10 bg-white/5 text-slate-300 hover:bg-white/10"
                          : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                    }`}
                  >
                    {t.pitch.groundingModes[gm] ?? gm}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Optional Goal */}
        <div className="md:col-span-2">
          <label className="mb-1 block text-[11px] font-semibold opacity-70">
            {t.pitch.goalLabel}
          </label>
          <input
            type="text"
            disabled={readOnly}
            value={intent.goal ?? ""}
            onChange={(e) => onIntentChange({ ...intent, goal: e.target.value })}
            placeholder={t.pitch.goalPlaceholder}
            className={`w-full rounded-xl border px-3 py-2 text-xs outline-none focus:border-indigo-500 ${
              isDark
                ? "border-white/15 bg-slate-900/70 text-white"
                : "border-slate-200 bg-slate-50 text-slate-900"
            }`}
          />
        </div>

        {/* Sparse-Map Context Booster */}
        <div
          className={`md:col-span-2 rounded-xl border p-3 ${
            isSparse
              ? "border-amber-400/50 bg-amber-500/10"
              : isDark
                ? "border-white/10 bg-white/[0.02]"
                : "border-slate-200 bg-slate-50/70"
          }`}
        >
          <div className="mb-1 flex items-center gap-1.5 text-xs font-semibold">
            {isSparse && <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />}
            <span>{isSparse ? t.pitch.sparseHintTitle : t.pitch.contextBoosterLabel}</span>
          </div>
          {isSparse && <p className="mb-2 text-[11px] opacity-80">{t.pitch.sparseHintDesc}</p>}
          <textarea
            rows={isSparse ? 3 : 2}
            disabled={readOnly}
            value={contextBooster}
            onChange={(e) => onContextBoosterChange(e.target.value)}
            placeholder={t.pitch.contextBoosterPlaceholder}
            className={`w-full rounded-lg border px-3 py-2 text-xs outline-none focus:border-indigo-500 ${
              isDark
                ? "border-white/15 bg-slate-950/80 text-white"
                : "border-slate-200 bg-white text-slate-900"
            }`}
          />
        </div>
      </div>

      {/* Detected Gaps & Inline Gap Filler */}
      {allGaps.length > 0 && (
        <div
          className={`rounded-2xl border p-4 ${
            isDark ? "border-white/10 bg-white/[0.03]" : "border-slate-200 bg-white shadow-2xs"
          }`}
        >
          <div className="mb-2.5 flex items-center gap-1.5 text-xs font-bold">
            <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
            {t.pitch.gapsHeading} ({allGaps.length})
          </div>
          <div className="space-y-2">
            {allGaps.slice(0, 5).map((gap, idx) => (
              <div key={idx} className="space-y-1">
                <div className="text-xs opacity-85">{gap}</div>
                {!readOnly && (
                  <input
                    type="text"
                    value={gapFills[idx] ?? ""}
                    onChange={(e) => onGapFillChange(idx, e.target.value)}
                    placeholder={t.pitch.gapFillPlaceholder}
                    className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none focus:border-indigo-500 ${
                      isDark
                        ? "border-white/10 bg-slate-900/60 text-white"
                        : "border-slate-200 bg-slate-50 text-slate-900"
                    }`}
                  />
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Storyboard Cards (Drag-to-Reorder) */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-bold uppercase tracking-wide opacity-75">
            {t.pitch.storyboardHeading}
          </h3>
          {outline && hasAi && !readOnly && (
            <div className="flex items-center gap-2">
              {deckStreaming ? (
                <>
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-500">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    {t.pitch.generatingDeck(streamProgress.done, streamProgress.total)}
                  </span>
                  <button
                    type="button"
                    onClick={onStopGenerating}
                    className="inline-flex items-center gap-1 rounded-full border border-red-400/50 px-3 py-1 text-xs font-semibold text-red-500 hover:bg-red-500/10"
                  >
                    <Square className="h-3 w-3" /> {t.pitch.stopGenerating}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={onGenerateDeck}
                  className="inline-flex items-center gap-1.5 rounded-full bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-emerald-500"
                >
                  <Play className="h-3.5 w-3.5" />
                  {t.pitch.generateDeckBtn}
                </button>
              )}
            </div>
          )}
        </div>

        {!outline ? (
          <div
            className={`rounded-2xl border border-dashed p-8 text-center text-xs opacity-75 ${
              isDark ? "border-white/15" : "border-slate-300"
            }`}
          >
            {t.pitch.storyboardEmpty}
          </div>
        ) : (
          <div className="space-y-2.5">
            {outline.governingThought && (
              <div
                className={`rounded-xl border-l-4 border-indigo-500 px-3.5 py-2.5 text-xs ${
                  isDark ? "bg-indigo-500/10 text-indigo-100" : "bg-indigo-50 text-indigo-950"
                }`}
              >
                <strong>{outline.deckTitle}:</strong> {outline.governingThought}
              </div>
            )}
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={handleDragEnd}
            >
              <SortableContext
                items={outline.slides.map((s) => s.slideId)}
                strategy={verticalListSortingStrategy}
              >
                <div className="space-y-2">
                  {outline.slides.map((item, idx) => (
                    <SortableOutlineCard
                      key={item.slideId}
                      item={item}
                      index={idx}
                      readOnly={readOnly}
                      isDark={isDark}
                      archetypeNames={t.pitch.archetypeNames}
                      reorderLabel={t.pitch.reorderOutlineSlide}
                      removeLabel={t.pitch.removeOutlineSlide}
                      onUpdate={(patch) => {
                        onOutlineChange({
                          ...outline,
                          slides: outline.slides.map((s) =>
                            s.slideId === item.slideId ? { ...s, ...patch } : s,
                          ),
                        });
                      }}
                      onDelete={() => {
                        if (outline.slides.length <= 1) return;
                        onOutlineChange({
                          ...outline,
                          slides: outline.slides
                            .filter((s) => s.slideId !== item.slideId)
                            .map((s, i) => ({ ...s, order: i })),
                        });
                      }}
                    />
                  ))}
                </div>
              </SortableContext>
            </DndContext>
          </div>
        )}
      </div>
    </div>
  );
};
