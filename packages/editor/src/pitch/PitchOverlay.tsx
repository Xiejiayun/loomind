import React, { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as Popover from "@radix-ui/react-popover";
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
  AlertCircle,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  GitBranch,
  Globe,
  GripVertical,
  Image as ImageIcon,
  LayoutGrid,
  LayoutTemplate,
  ListChecks,
  Loader2,
  Maximize2,
  MessageSquareText,
  MoreHorizontal,
  MonitorPlay,
  Network,
  Clapperboard,
  ClipboardCheck,
  Search,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Square,
  Trash2,
  X,
} from "lucide-react";
import {
  compileSmartPitchDeck,
  computeDeckSlideStaleness,
  createPitchTopicHashCache,
  computeSlideLayout,
  extractPitchSignals,
  generateId,
  getPitchDeckByteUsage,
  getPresentationTheme,
  guardStalePitchSlidesForDelivery,
  inspectPitchExportReadiness,
  isChineseLocale,
  PITCH_THEME_LIST,
  PitchDeckV2Schema,
  scoreDeckRhythm,
  type InlineAsset,
  type PitchDeckV2,
  type PitchExportReadinessSummary,
  type PitchIntentConfig,
  type PitchOutline,
  type PitchQaItem,
  type PitchSlideV2,
  type PresentationThemeId,
  type PresentationThemeSpec,
  type SlideArchetype,
} from "@loomind/core";
import {
  AiClientError,
  applyAiCommandsDetailed,
  buildSlideWriteBackProposals,
  defaultPitchIntentForSheet,
  generatePitchOutline,
  prepareGeneratedPitchDeck,
  researchPitchGap,
  runPitchSlideOp,
  synthesizePitchDeck,
  type AiProposalItem,
  type AiSourcePassageInput,
  type AiStreamEvent,
  type PitchGapResearchResult,
  type PitchSlideOp,
  type PitchWebContextImage,
} from "@loomind/ai";
import type { AiSourceTaskSession, EditorAiRuntime } from "../ai-runtime.js";
import { processImageFileForTopic, resolveInlineAssetImageSrc } from "../canvas/image-utils.js";
import { isImeComposingEvent } from "../chrome/input-guards.js";
import { useMindmapStore, useMindmapStoreApi } from "../context.js";
import { useEditorI18n } from "../i18n.js";
import { useExportAction } from "../use-export-action.js";
import {
  convertSlideArchetype,
  getCompatibleArchetypes,
  resolveActivePitchDeck,
} from "./compiler.js";
import {
  InspectClaimContext,
  TeachingContext,
  mergeGapResearchSpeakerCaveats,
  type GapResearchTrigger,
  type ImagePickerTrigger,
} from "./SlideRenderer.js";
import { SlideStage, SlideThumbnail } from "./SlideStage.js";
import { useSlideRailKeyboardSensor } from "./slide-rail-keyboard.js";
import { StoryboardPanel } from "./StoryboardPanel.js";
import { ChartDataNotes } from "./ChartDataNotes.js";
import { LivingMap, PresentationPanel } from "./LivingMap.js";
import { buildStoryMap } from "./presentation-map.js";
import { DeepDive } from "./DeepDive.js";
import { findClaimKey } from "./pitch-evidence.js";
import { DirectorPanel } from "./DirectorPanel.js";
import { PitchCopilot } from "./PitchCopilot.js";
import { usePresenterWindow } from "./presenter-window.js";
import type { MeetingRecord } from "./copilot.js";
import { MeetingReview } from "./MeetingReview.js";
import { prepareMeeting } from "./meeting-memory.js";
import { finishInTwoMinutes, revealCount, slideSeconds, type PresentationRoute } from "./presentation-route.js";
import { getSlideChartData } from "./chart-presentation.js";
import { capturePitchSlideTarget, getPitchSourceSlideIndices, isPitchSlideTargetCurrent, isPitchSlideViewCurrent, type PitchSlideTarget } from "./source-target.js";
import { SpeakerScriptPreview, SpeakerScriptView } from "./SpeakerScriptPreview.js";
import { PitchProposalChanges } from "./PitchProposalChanges.js";
import { prepareManualPitchPatch, retainManualSourceReview } from "./manual-grounding.js";
import { describePitchManualChanges } from "./source-edit-model.js";

const PitchSourceEditor = React.lazy(() => import("./PitchSourceEditor.js"));

// ============================================================================
// PitchOverlay: 3-Mode Interactive Pitch Studio (Setup / Studio / Present)
// - Offline-first: resolves persisted `sheet.pitchDeck` or compiles offline
//   without mutating the document on mere open/preview.
// - AI-enhanced when `aiRuntime` is passed: Storyboard checkpoint, streaming
//   slide-by-slide synthesis, and per-slide AI refinement menu.
// - Clean `readOnly` support & `onJumpToTopic` navigation back to Mindmap.
// ============================================================================

export type PitchStudioMode = "setup" | "studio" | "present";

export interface PitchOverlayProps {
  appearance?: "dark" | "light";
  readOnly?: boolean;
  aiRuntime?: EditorAiRuntime;
  /** User-supplied source passages preserved from home/chat so Pitch grounds in original materials. */
  sourcePassages?: AiSourcePassageInput[];
  sourceSession?: AiSourceTaskSession | null;
  onSourceSessionChange?: (session: AiSourceTaskSession) => void;
  sourceTaskRestoreRequired?: boolean;
  /** Optional persisted research briefs / source descriptions collected from the map's AI chat. */
  researchContextNotes?: string;
  /** Optional proxy URL builder used by PPTX export when direct external image fetches fail. */
  assetProxyUrlBuilder?: (externalUrl: string) => string;
  onJumpToTopic?: (topicId: string) => void;
}

const AI_SLIDE_OPS: readonly PitchSlideOp[] = [
  "sharpen_takeaway",
  "deepen_insight",
  "switch_archetype",
  "rewrite_for_audience",
  "red_team_slide",
  "expand_speaker_script",
];

const BRAND_ACCENT_PRESETS: readonly string[] = [
  "#3730A3",
  "#0F766E",
  "#C2410C",
  "#1D4ED8",
  "#7C3AED",
  "#BE123C",
  "#047857",
];

type QuickSlideTemplateId =
  | "structured-list"
  | "bento-grid"
  | "comparison-matrix"
  | "timeline-roadmap"
  | "kpi-scorecard"
  | "section-divider";

const QUICK_SLIDE_TEMPLATES: ReadonlyArray<{ id: QuickSlideTemplateId; archetype: SlideArchetype }> = [
  { id: "structured-list", archetype: "structured-list" },
  { id: "bento-grid", archetype: "bento-grid" },
  { id: "comparison-matrix", archetype: "comparison-matrix" },
  { id: "timeline-roadmap", archetype: "timeline-roadmap" },
  { id: "kpi-scorecard", archetype: "kpi-scorecard" },
  { id: "section-divider", archetype: "section-divider" },
];

const ARCHETYPE_VARIANT_OPTIONS: Partial<Record<SlideArchetype, ReadonlyArray<{ id: string; labelZh: string; labelEn: string }>>> = {
  "bento-grid": [
    { id: "bento-2x2", labelZh: "均衡 2×2", labelEn: "Balanced 2×2" },
    { id: "bento-3col", labelZh: "三列等宽", labelEn: "3-Column Grid" },
    { id: "bento-1+2", labelZh: "左大右二 (1+2)", labelEn: "Feature 1+2" },
    { id: "bento-1+3", labelZh: "左大右三 (1+3)", labelEn: "Feature 1+3" },
  ],
  "structured-list": [
    { id: "clean-list", labelZh: "编辑清单", labelEn: "Editorial List" },
    { id: "numbered-list", labelZh: "编号步骤", labelEn: "Numbered Steps" },
  ],
  "executive-thesis": [
    { id: "thesis-plus-pillars", labelZh: "上结论下支柱", labelEn: "Top Thesis + Pillars" },
    { id: "decision-brief", labelZh: "左右决策简报", labelEn: "Split Decision Brief" },
  ],
  "subtree-spotlight": [
    { id: "diagram-right-60", labelZh: "左文右图", labelEn: "Diagram Right" },
    { id: "diagram-left-60", labelZh: "左图右文", labelEn: "Diagram Left" },
  ],
  "split-insight-visual": [
    { id: "media-right", labelZh: "左洞察右图", labelEn: "Visual Right" },
    { id: "media-left", labelZh: "左图右洞察", labelEn: "Visual Left" },
    { id: "visual-focus", labelZh: "大图画廊主视觉", labelEn: "Gallery Focus" },
    { id: "chart-dominant", labelZh: "图表主视觉", labelEn: "Chart Dominant" },
  ],
  "hero-cover": [
    { id: "editorial-split-visual", labelZh: "左文右画廊封面", labelEn: "Split Visual Cover" },
    { id: "editorial-left", labelZh: "纯排版封面", labelEn: "Editorial Typography" },
  ],
};

function formatElapsedTime(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export interface PresentationTimerSnapshot {
  seconds: number;
  running: boolean;
}

export interface PresentationTimerStore {
  getSnapshot: () => PresentationTimerSnapshot;
  subscribe: (listener: () => void) => () => void;
  toggle: () => void;
  reset: () => void;
  startSession: () => void;
  stopSession: () => void;
}

export function createPresentationTimerStore(): PresentationTimerStore {
  let snapshot: PresentationTimerSnapshot = { seconds: 0, running: true };
  let active = false;
  let intervalId: ReturnType<typeof setInterval> | null = null;
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of listeners) listener();
  };

  const syncInterval = () => {
    if (intervalId !== null) {
      clearInterval(intervalId);
      intervalId = null;
    }
    if (active && snapshot.running) {
      intervalId = setInterval(() => {
        snapshot = { ...snapshot, seconds: snapshot.seconds + 1 };
        emit();
      }, 1000);
    }
  };

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    toggle: () => {
      snapshot = { ...snapshot, running: !snapshot.running };
      syncInterval();
      emit();
    },
    reset: () => {
      if (snapshot.seconds === 0) return;
      snapshot = { ...snapshot, seconds: 0 };
      emit();
    },
    startSession: () => {
      active = true;
      snapshot = { seconds: 0, running: true };
      syncInterval();
      emit();
    },
    stopSession: () => {
      active = false;
      syncInterval();
    },
  };
}

const PresenterTimerControls: React.FC<{ timerStore: PresentationTimerStore }> = React.memo(({ timerStore }) => {
  const { t } = useEditorI18n();
  const { seconds, running } = useSyncExternalStore(timerStore.subscribe, timerStore.getSnapshot, timerStore.getSnapshot);
  return (
    <div className="flex items-center gap-1 font-mono text-xs text-indigo-300">
      <span role="timer" aria-label={t.pitch.elapsedTime} aria-live="off" className="mr-auto inline-flex items-center gap-1.5 pr-2">
        <Clock className="h-3.5 w-3.5" aria-hidden="true" />
        {formatElapsedTime(seconds)}
      </span>
      <button
        type="button"
        onClick={timerStore.toggle}
        aria-label={running ? t.pitch.pauseTimer : t.pitch.resumeTimer}
        className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-300"
      >
        {running ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
      </button>
      <button
        type="button"
        onClick={timerStore.reset}
        aria-label={t.pitch.resetTimer}
        className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-300"
      >
        <RotateCcw className="h-4 w-4" />
      </button>
    </div>
  );
});
PresenterTimerControls.displayName = "PresenterTimerControls";

const PresentElapsedBadge: React.FC<{ timerStore: PresentationTimerStore }> = React.memo(({ timerStore }) => {
  const { t } = useEditorI18n();
  const { seconds } = useSyncExternalStore(timerStore.subscribe, timerStore.getSnapshot, timerStore.getSnapshot);
  return (
    <span role="timer" aria-label={t.pitch.elapsedTime} aria-live="off" className="hidden items-center gap-1 px-1.5 font-mono text-[11px] text-slate-300 md:inline-flex">
      <Clock className="h-3 w-3 opacity-75" aria-hidden="true" />{formatElapsedTime(seconds)}
    </span>
  );
});
PresentElapsedBadge.displayName = "PresentElapsedBadge";

interface PendingSlideProposal {
  slideId: string;
  target: PitchSlideTarget;
  op: PitchSlideOp;
  before: PitchSlideV2;
  after: PitchSlideV2;
  saveError?: string;
  qaBefore?: PitchQaItem[];
  qaAfter?: PitchQaItem[];
  qaAdditions?: PitchQaItem[];
}

interface ActiveGapResearch {
  trigger: GapResearchTrigger;
  target: PitchSlideTarget;
  loading: boolean;
  result?: PitchGapResearchResult;
  error?: string;
}

function cloneSlideWithFreshIds(target: PitchSlideV2): PitchSlideV2 {
  const cloned =
    typeof structuredClone === "function"
      ? structuredClone(target)
      : (JSON.parse(JSON.stringify(target)) as PitchSlideV2);
  cloned.slideId = generateId("slide");
  cloned.userEdited = true;
  cloned.blocks = cloned.blocks.map((block) => {
    const freshBlockId = generateId("blk");
    if (block.kind === "cards") {
      return {
        ...block,
        id: freshBlockId,
        items: block.items.map((item) => ({
          ...item,
          id: generateId("card"),
        })),
      };
    }
    if (block.kind === "quadrant") {
      return {
        ...block,
        id: freshBlockId,
        items: block.items.map((item) => ({
          ...item,
          id: generateId("quad"),
        })),
      };
    }
    return { ...block, id: freshBlockId };
  });
  return cloned;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const selector = [
    "a[href]",
    "button:not([disabled])",
    "input:not([disabled])",
    "select:not([disabled])",
    "textarea:not([disabled])",
    "[tabindex]:not([tabindex='-1'])",
  ].join(",");
  return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
    (el) => !el.hasAttribute("inert") && el.tabIndex >= 0 && el.offsetParent !== null,
  );
}

interface SortableThumbItemProps {
  doc: import("@loomind/core").MindmapDocument;
  sheetId: string;
  slide: PitchSlideV2;
  theme: PresentationThemeSpec;
  index: number;
  total: number;
  selected: boolean;
  staleStatus: "fresh" | "updated" | "deleted";
  locale: import("@loomind/core").Locale;
  readOnly: boolean;
  isDark: boolean;
  staleLabels: { updated: string; deleted: string };
  actionLabels: { drag: string; duplicate: string; del: string; hide: string; show: string };
  navigateLabel: string;
  onSelectSlide: (index: number) => void;
  onDuplicateSlide: (index: number) => void;
  onToggleHiddenSlide: (index: number) => void;
  onDeleteSlide: (index: number) => void;
}

export const SortableThumbItem: React.FC<SortableThumbItemProps> = React.memo(({
  doc,
  sheetId,
  slide,
  theme,
  index,
  total,
  selected,
  staleStatus,
  locale,
  readOnly,
  isDark,
  staleLabels,
  actionLabels,
  navigateLabel,
  onSelectSlide,
  onDuplicateSlide,
  onToggleHiddenSlide,
  onDeleteSlide,
}) => {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: `slide:${index}`,
    disabled: readOnly,
  });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : slide.hidden ? 0.55 : 1,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`group relative min-w-0 overflow-hidden rounded-xl border p-2 transition ${
        selected
          ? "border-indigo-500 bg-indigo-500/10 ring-1 ring-indigo-500/40"
          : isDark
            ? "border-white/10 bg-white/[0.03] hover:border-white/25"
            : "border-slate-200 bg-white hover:border-slate-300"
      }`}
    >
      <div className="mb-1.5 flex items-center justify-between gap-1 text-[10.5px]">
        <div className="flex items-center gap-1">
          {!readOnly && (
            <button
              ref={setActivatorNodeRef}
              type="button"
              {...attributes}
              {...listeners}
              aria-label={actionLabels.drag}
              data-pitch-drag-handle
              title={actionLabels.drag}
              className="inline-flex min-h-8 min-w-8 cursor-grab items-center justify-center rounded opacity-60 hover:opacity-100 focus-visible:outline-2 focus-visible:outline-indigo-500 active:cursor-grabbing"
            >
              <GripVertical className="h-3 w-3" />
            </button>
          )}
          <span className={`font-mono font-bold ${slide.hidden ? "line-through opacity-45" : "opacity-75"}`}>
            {String(index + 1).padStart(2, "0")}
          </span>
          {slide.hidden && (
            <EyeOff className="h-2.5 w-2.5 opacity-60" aria-hidden="true" />
          )}
          {staleStatus !== "fresh" && (
            <span
              title={staleStatus === "deleted" ? staleLabels.deleted : staleLabels.updated}
              className={`inline-flex items-center gap-0.5 rounded-full px-1.5 py-px text-[9.5px] font-semibold ${
                staleStatus === "deleted"
                  ? "bg-red-500/15 text-red-500"
                  : "bg-amber-500/15 text-amber-600 dark:text-amber-300"
              }`}
            >
              <AlertCircle className="h-2.5 w-2.5" />
            </span>
          )}
        </div>
        {!readOnly && (
          <div className="flex items-center gap-0.5 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleHiddenSlide(index);
              }}
              aria-label={slide.hidden ? actionLabels.show : actionLabels.hide}
              title={slide.hidden ? actionLabels.show : actionLabels.hide}
              className="inline-flex min-h-8 min-w-8 items-center justify-center rounded hover:bg-black/10 focus-visible:outline-2 focus-visible:outline-indigo-500 dark:hover:bg-white/10"
            >
              {slide.hidden ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onDuplicateSlide(index);
              }}
              aria-label={actionLabels.duplicate}
              title={actionLabels.duplicate}
              className="inline-flex min-h-8 min-w-8 items-center justify-center rounded hover:bg-black/10 focus-visible:outline-2 focus-visible:outline-indigo-500 dark:hover:bg-white/10"
            >
              <Copy className="h-3 w-3" />
            </button>
            {total > 1 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onDeleteSlide(index);
                }}
                aria-label={actionLabels.del}
                title={actionLabels.del}
                className="inline-flex min-h-8 min-w-8 items-center justify-center rounded hover:bg-red-500/15 hover:text-red-500 focus-visible:outline-2 focus-visible:outline-indigo-500"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            )}
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={() => onSelectSlide(index)}
        aria-label={navigateLabel}
        aria-current={selected ? "true" : undefined}
        className="block w-full min-w-0 overflow-hidden rounded-lg text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500"
      >
        <SlideThumbnail
          doc={doc}
          sheetId={sheetId}
          slide={slide}
          theme={theme}
          slideIndex={index}
          totalSlides={total}
          locale={locale}
          eager={selected}
        />
      </button>
    </div>
  );
});
SortableThumbItem.displayName = "SortableThumbItem";

export const PitchOverlay: React.FC<PitchOverlayProps> = ({
  appearance,
  readOnly = false,
  aiRuntime,
  sourcePassages,
  sourceSession,
  onSourceSessionChange,
  sourceTaskRestoreRequired = false,
  researchContextNotes,
  assetProxyUrlBuilder,
  onJumpToTopic,
}) => {
  const pitchMode = useMindmapStore((s) => s.pitchMode);
  const activeSheetId = useMindmapStore((s) => s.doc.activeSheetId);
  if (!pitchMode) return null;
  return (
    <PitchOverlayContent
      key={activeSheetId}
      appearance={appearance}
      readOnly={readOnly}
      aiRuntime={aiRuntime}
      sourcePassages={sourcePassages}
      sourceSession={sourceSession}
      onSourceSessionChange={onSourceSessionChange}
      sourceTaskRestoreRequired={sourceTaskRestoreRequired}
      researchContextNotes={researchContextNotes}
      assetProxyUrlBuilder={assetProxyUrlBuilder}
      onJumpToTopic={onJumpToTopic}
    />
  );
};

const PitchOverlayContent: React.FC<PitchOverlayProps> = ({
  appearance,
  readOnly = false,
  aiRuntime,
  sourcePassages,
  sourceSession,
  onSourceSessionChange,
  sourceTaskRestoreRequired = false,
  researchContextNotes,
  assetProxyUrlBuilder,
  onJumpToTopic,
}) => {
  const storeApi = useMindmapStoreApi();
  const setPitchMode = useMindmapStore((s) => s.setPitchMode);
  const dispatch = useMindmapStore((s) => s.dispatch);
  const adapter = useMindmapStore((s) => s.adapter);
  const doc = useMindmapStore((s) => s.doc);
  const { locale, t } = useEditorI18n();

  const sheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
  const isDark = appearance === "dark";
  const sourceSessionRef = useRef(sourceSession);
  sourceSessionRef.current = sourceSession;
  const sourceBlocked = sourceTaskRestoreRequired || Boolean(sourceSession && (!sourceSession.task.continuationToken ||
    sheet.sourceTask?.taskId !== sourceSession.task.taskId || sheet.sourceTask.selectionHash !== sourceSession.task.selectionHash || sheet.sourceTask.mode !== sourceSession.task.mode));
  const hasAi = Boolean(aiRuntime?.transport && !readOnly && !sourceBlocked);
  const canResearchGap = hasAi && sourceSession?.task.mode !== "sources_only";
  const handleSourceEvent = useCallback((event: AiStreamEvent) => {
    if (event.event !== "meta" || !event.data.sourceTask) return;
    const current = sourceSessionRef.current;
    const receipt = event.data.sourceTask;
    if (!current || current.task.taskId !== receipt.taskId || current.task.selectionHash !== receipt.selectionHash) return;
    const next = { ...current, task: { ...current.task, continuationToken: receipt.continuationToken } };
    sourceSessionRef.current = next;
    onSourceSessionChange?.(next);
  }, [onSourceSessionChange]);
  const sourceOptions = useCallback(() => sourceSessionRef.current ? {
    sourceTask: sourceSessionRef.current.task,
    sourceTaskContinuation: "pitch" as const,
    sourcePassages: sourceSessionRef.current.sourcePassages,
    onEvent: handleSourceEvent,
  } : { ...(sourcePassages?.length ? { sourcePassages } : {}) }, [sourcePassages, handleSourceEvent]);
  const sourceMode = sourceSession?.task.mode;
  const sourceIntent = useCallback((value: PitchIntentConfig): PitchIntentConfig => sourceMode ? {
    ...value, groundingMode: sourceMode === "sources_only" ? "with_sources" : "opt_in_web",
  } : value, [sourceMode]);
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;

  const [mode, setMode] = useState<PitchStudioMode>("studio");
  const [slideIdx, setSlideIdx] = useState(0);
  const [presentIdx, setRawPresentIdx] = useState(0);
  const [directorOpen, setDirectorOpen] = useState(false);
  const { presenter, blocked: popupBlocked, open: openPresenter, close: closePresenter } = usePresenterWindow(t.pitch.copilot);
  const [meetingRecords, setMeetingRecords] = useState<MeetingRecord[]>([]);
  const [meetingReview, setMeetingReview] = useState<typeof doc | null>(null);
  const meetingTrigger = useRef<HTMLButtonElement>(null);
  const directorTrigger = useRef<HTMLButtonElement>(null);
  const [route, setRoute] = useState<PresentationRoute | null>(null);
  const [revealed, setRevealed] = useState(0);
  const setPresentIdx = useCallback((next: React.SetStateAction<number>) => {
    setRevealed(0);
    setRawPresentIdx(next);
  }, []);
  const [presentPanel, setPresentPanel] = useState<"map" | { claim?: string } | null>(null);
  const [mapBranchId, setMapBranchId] = useState<string>();
  const followMap = mapBranchId !== undefined || route?.kind === "explore";
  const mapTrigger = useRef<HTMLButtonElement>(null);
  const diveTrigger = useRef<HTMLButtonElement>(null);
  const [railOpen, setRailOpen] = useState(() =>
    typeof window === "undefined" ? true : window.innerWidth >= 768,
  );
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<"notes" | "qa">("notes");
  const [footerActionsOpen, setFooterActionsOpen] = useState(false);
  const footerMoreTriggerRef = useRef<HTMLButtonElement>(null);
  const footerNotesTriggerRef = useRef<HTMLButtonElement>(null);
  const [presentNotesOpen, setPresentNotesOpen] = useState(false);
  const [overviewGridOpen, setOverviewGridOpen] = useState(false);
  const [presentBlackout, setPresentBlackout] = useState(false);
  const presentTimerStoreRef = useRef<PresentationTimerStore | null>(null);
  if (!presentTimerStoreRef.current) {
    presentTimerStoreRef.current = createPresentationTimerStore();
  }
  const presentTimerStore = presentTimerStoreRef.current;
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [showBadges, setShowBadges] = useState(false);
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const [archetypeMenuOpen, setArchetypeMenuOpen] = useState(false);
  const [aiMenuOpen, setAiMenuOpen] = useState(false);

  // Local non-persisted preview overrides (theme/accent/streaming) so opening Pitch never mutates doc
  const [previewThemeId, setPreviewThemeId] = useState<PresentationThemeId | undefined>(undefined);
  const [previewBrandAccent, setPreviewBrandAccent] = useState<string | null | undefined>(undefined);
  const [streamingDeck, setStreamingDeck] = useState<PitchDeckV2 | null>(null);

  // Phase 2 co-creation states: non-destructive slide diff, web gap research, mindmap write-back
  const [pendingSlideProposal, setPendingSlideProposal] = useState<PendingSlideProposal | null>(null);
  const [diffViewMode, setDiffViewMode] = useState<"after" | "before">("after");
  const [proposalView, setProposalView] = useState<"slide" | "script">("slide");
  const [sourceEditorSession, setSourceEditorSession] = useState<{
    target: PitchSlideTarget;
    initialMode: "edit" | "view";
    initialSection: "slide" | "notes";
    returnFocusTo: HTMLElement | null;
  } | null>(null);
  const sourceEditorSessionRef = useRef(sourceEditorSession);
  sourceEditorSessionRef.current = sourceEditorSession;
  const pendingSlideProposalRef = useRef(pendingSlideProposal);
  pendingSlideProposalRef.current = pendingSlideProposal;
  const fullContentTriggerRef = useRef<HTMLButtonElement>(null);
  const presentContentTriggerRef = useRef<HTMLButtonElement>(null);
  const aiRefineTriggerRef = useRef<HTMLButtonElement>(null);
  const scriptComparisonRef = useRef<HTMLDivElement>(null);
  const lastSaveErrorRef = useRef<string | null>(null);
  const [manualEditNotice, setManualEditNotice] = useState<string | null>(null);
  const [gapResearch, setGapResearch] = useState<ActiveGapResearch | null>(null);
  const [discoveredWebImages, setDiscoveredWebImages] = useState<PitchWebContextImage[]>([]);
  const [activeImagePicker, setActiveImagePicker] = useState<ImagePickerTrigger | null>(null);
  const [imageUploadBusy, setImageUploadBusy] = useState(false);
  const [imageUploadError, setImageUploadError] = useState<string | null>(null);
  const activeImagePickerRef = useRef(activeImagePicker);
  const imagePickerTargetRef = useRef<PitchSlideTarget | undefined>(undefined);
  const imagePickerOpenerRef = useRef<HTMLElement | null>(null);
  const gapResearchOpenerRef = useRef<HTMLElement | null>(null);
  const writeBackOpenerRef = useRef<HTMLElement | null>(null);
  activeImagePickerRef.current = activeImagePicker;
  const [writeBackOpen, setWriteBackOpen] = useState(false);
  const writeBackTargetRef = useRef<PitchSlideTarget | undefined>(undefined);
  const [writeBackProposals, setWriteBackProposals] = useState<AiProposalItem[]>([]);
  const [writeBackSelected, setWriteBackSelected] = useState<Record<string, boolean>>({});
  const [writeBackNotice, setWriteBackNotice] = useState<string | null>(null);
  const [exportWarning, setExportWarning] = useState<PitchExportReadinessSummary | null>(null);
  const [exportDeliveryNotice, setExportDeliveryNotice] = useState<string | null>(null);

  // Storyboard / AI states
  const digest = useMemo(() => mode === "setup" ? extractPitchSignals(doc, sheet.id) : null, [mode, doc, sheet.id]);
  const [intent, setIntent] = useState<PitchIntentConfig | undefined>(() => sheet.pitchDeck?.intent);
  const enterSetup = () => {
    setIntent((previous) => previous ?? defaultPitchIntentForSheet(doc, sheet.id, locale));
    setMode("setup");
  };
  const [contextBooster, setContextBooster] = useState("");
  const [outline, setOutline] = useState<PitchOutline | null>(null);
  const [gapFills, setGapFills] = useState<Record<number, string>>({});
  const [outlineLoading, setOutlineLoading] = useState(false);
  const [deckStreaming, setDeckStreaming] = useState(false);
  const deckStreamingRef = useRef(deckStreaming);
  deckStreamingRef.current = deckStreaming;
  const [streamProgress, setStreamProgress] = useState({ done: 0, total: 0 });
  const [slideOpLoading, setSlideOpLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  const isAbortError = (err: unknown, signal: AbortSignal): boolean =>
    signal.aborted ||
    (err instanceof AiClientError && err.code === "ABORTED") ||
    (err as Error)?.name === "AbortError";

  const abortRef = useRef<AbortController | null>(null);
  const requestSourceTaskRef = useRef<AiSourceTaskSession["task"] | null>(null);
  const requestSlideRef = useRef<PitchSlideTarget | null>(null);
  const currentTargetRef = useRef<PitchSlideTarget | undefined>(undefined);
  const dragDeckRef = useRef<PitchDeckV2 | null>(null);
  const mountedRef = useRef(true);
  const rootRef = useRef<HTMLDivElement>(null);
  const overlayId = useId();
  const overviewId = `${overlayId}-overview`;
  const notesId = `${overlayId}-notes`;
  const desktopNotesId = `${overlayId}-desktop-notes`;
  const overviewTriggerRef = useRef<HTMLButtonElement>(null);
  const overviewSelectedRef = useRef<HTMLButtonElement>(null);
  const studioOverviewRef = useRef<HTMLDivElement>(null);
  const notesTriggerRef = useRef<HTMLButtonElement>(null);
  const menusRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const brandAccentTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { status: exportStatus, runExport } = useExportAction();
  const cancelPendingEdits = useCallback(() => {
    if (brandAccentTimerRef.current) clearTimeout(brandAccentTimerRef.current);
    brandAccentTimerRef.current = null;
  }, []);

  // Invalidate ownership before aborting: a superseded request must never clear
  // the next request's state or persist its partially generated deck.
  const cancelAiRequest = useCallback(() => {
    const previous = abortRef.current;
    abortRef.current = null;
    requestSlideRef.current = null;
    previous?.abort();
    setOutlineLoading(false);
    setDeckStreaming(false);
    setSlideOpLoading(false);
    setStreamingDeck(null);
    setGapResearch(null);
    setPendingSlideProposal(null);
  }, []);
  const isSourceScopeCurrent = useCallback(() => {
    const requested = requestSourceTaskRef.current;
    if (!requested) return true;
    const selected = sourceSessionRef.current?.task;
    const marker = storeApi.getState().doc.sheets.find((item) => item.id === sheet.id)?.sourceTask;
    return selected?.taskId === requested.taskId && selected.selectionHash === requested.selectionHash && selected.mode === requested.mode &&
      marker?.taskId === requested.taskId && marker.selectionHash === requested.selectionHash && marker.mode === requested.mode;
  }, [storeApi, sheet.id]);
  const ownsAiRequest = useCallback((controller: AbortController) =>
    mountedRef.current && !readOnlyRef.current && abortRef.current === controller && isSourceScopeCurrent(), [isSourceScopeCurrent]);
  const sourceScope = sourceSession ? `${sourceSession.task.taskId}:${sourceSession.task.selectionHash}` : "";
  useEffect(() => {
    cancelAiRequest();
    setOutline(null);
    setGapFills({});
    setDiscoveredWebImages([]);
  }, [sourceScope, sourceBlocked, cancelAiRequest]);
  const dismissGapResearch = useCallback((restoreFocus = false) => {
    cancelAiRequest();
    setGapResearch(null);
    const opener = gapResearchOpenerRef.current;
    gapResearchOpenerRef.current = null;
    if (restoreFocus && opener?.isConnected) {
      requestAnimationFrame(() => opener.focus({ preventScroll: true }));
    }
  }, [cancelAiRequest]);
  const dismissImagePicker = useCallback((restoreFocus = false) => {
    activeImagePickerRef.current = null;
    imagePickerTargetRef.current = undefined;
    setActiveImagePicker(null);
    setImageUploadBusy(false);
    setImageUploadError(null);
    const opener = imagePickerOpenerRef.current;
    imagePickerOpenerRef.current = null;
    if (restoreFocus && opener?.isConnected) {
      opener.focus({ preventScroll: true });
    }
  }, []);
  const dismissWriteBack = useCallback((restoreFocus = false) => {
    setWriteBackOpen(false);
    const opener = writeBackOpenerRef.current;
    writeBackOpenerRef.current = null;
    if (restoreFocus && opener?.isConnected) {
      requestAnimationFrame(() => opener.focus({ preventScroll: true }));
    }
  }, []);
  useEffect(() => {
    if (!readOnly) return;
    cancelAiRequest();
    cancelPendingEdits();
    dismissImagePicker();
  }, [readOnly, cancelAiRequest, cancelPendingEdits, dismissImagePicker]);

  // Resolve active PitchDeckV2 (streaming draft > persisted sheet.pitchDeck > offline smart compile)
  const resolvedDeck: PitchDeckV2 = useMemo(() => {
    if (streamingDeck) return streamingDeck;
    return resolveActivePitchDeck(doc, {
      sheetId: sheet.id,
      locale,
      appearance,
      themeId: previewThemeId,
    });
  }, [streamingDeck, doc, sheet.id, locale, appearance, previewThemeId]);

  const latestDeckRef = useRef(resolvedDeck);
  latestDeckRef.current = resolvedDeck;

  const effectiveBrandAccent =
    previewBrandAccent === null
      ? undefined
      : previewBrandAccent ?? resolvedDeck.theme.brandAccent;

  const activeTheme = useMemo(
    () =>
      getPresentationTheme(
        previewThemeId ?? resolvedDeck.theme.themeId,
        appearance,
        effectiveBrandAccent,
      ),
    [previewThemeId, resolvedDeck.theme.themeId, effectiveBrandAccent, appearance],
  );

  const pitchHashCacheRef = useRef<ReturnType<typeof createPitchTopicHashCache> | null>(null);
  if (!pitchHashCacheRef.current) {
    pitchHashCacheRef.current = createPitchTopicHashCache();
  }
  const stalenessCacheRef = useRef<{
    deck: PitchDeckV2;
    sheet: typeof sheet;
    value: ReturnType<typeof computeDeckSlideStaleness>;
  } | null>(null);
  const staleness = useMemo(() => {
    const prev = stalenessCacheRef.current;
    if (prev && prev.deck === resolvedDeck && prev.sheet === sheet) {
      return prev.value;
    }
    const next = computeDeckSlideStaleness(resolvedDeck, sheet, pitchHashCacheRef.current ?? undefined);
    stalenessCacheRef.current = { deck: resolvedDeck, sheet, value: next };
    return next;
  }, [resolvedDeck, sheet]);

  const rhythmScore = useMemo(() => scoreDeckRhythm(resolvedDeck.slides), [resolvedDeck.slides]);
  const [byteUsage, setByteUsage] = useState(() => getPitchDeckByteUsage(resolvedDeck));
  const initialByteUsageSyncedRef = useRef(false);
  useEffect(() => {
    if (deckStreaming || mode === "present") return;
    if (!initialByteUsageSyncedRef.current) {
      initialByteUsageSyncedRef.current = true;
      setByteUsage(getPitchDeckByteUsage(resolvedDeck));
      return;
    }
    const timer = setTimeout(() => {
      setByteUsage(getPitchDeckByteUsage(resolvedDeck));
    }, 200);
    return () => clearTimeout(timer);
  }, [resolvedDeck, deckStreaming, mode]);

  const slides = resolvedDeck.slides;
  const directorSlides = useMemo(() => directorOpen ? guardStalePitchSlidesForDelivery(resolvedDeck, sheet).slides : slides,
    [directorOpen, resolvedDeck, sheet, slides]);
  const presentableEntries = useMemo(() => (route?.pages ?? slides.map((_, index) => index))
    .flatMap(sourceIndex => {
      const slide = slides[sourceIndex];
      return slide && !slide.hidden ? [{ slide, sourceIndex }] : [];
    }), [route, slides]);
  const presentableSlides = useMemo(() => presentableEntries.map(entry => entry.slide), [presentableEntries]);
  const storyBranches = useMemo(() => mode === "present" && (followMap || presentPanel === "map")
    ? buildStoryMap(sheet, presentableSlides, t.pitch.mapMain) : [], [followMap, mode, presentPanel, presentableSlides, sheet, t.pitch.mapMain]);
  const safeSlideIdx = Math.max(0, Math.min(slideIdx, Math.max(0, slides.length - 1)));
  const currentSlide = slides[safeSlideIdx];
  const slideOwner = useMemo(() => ({ sheetId: sheet.id, index: safeSlideIdx, mode, readOnly, deckStreaming }), [sheet.id, safeSlideIdx, mode, readOnly, deckStreaming]);
  const currentTarget = useMemo(() => capturePitchSlideTarget(doc, sheet.id, resolvedDeck, safeSlideIdx, slideOwner), [doc, sheet.id, resolvedDeck, safeSlideIdx, slideOwner]);
  currentTargetRef.current = currentTarget;
  const safePresentIdx = Math.max(0, Math.min(presentIdx, Math.max(0, presentableSlides.length - 1)));
  const currentBranches = storyBranches.filter(branch => branch.pages.includes(safePresentIdx));
  const currentBranch = currentBranches.find(branch => branch.id === mapBranchId) ?? currentBranches[0];
  const activePresentSlide = presentableSlides[safePresentIdx];
  const nextPresentSlide = presentableSlides[safePresentIdx + 1];
  const presentSourceIndex = presentableEntries[safePresentIdx]?.sourceIndex;
  const directorCue = presentSourceIndex === undefined ? undefined : route?.cues.get(presentSourceIndex);
  const teaching = route?.kind === "teach";
  const revealSteps = teaching && activePresentSlide ? revealCount(activePresentSlide) : 0;
  const moreSteps = revealed < revealSteps;
  const stepPresentation = useCallback((direction: 1 | -1) => {
    if ((direction === 1 && moreSteps) || (direction === -1 && revealed > 0)) {
      setRevealed(count => Math.max(0, Math.min(revealSteps, count + direction)));
      return;
    }
    setPresentIdx(index => Math.max(0, Math.min(presentableSlides.length - 1, index + direction)));
  }, [moreSteps, revealed, revealSteps, presentableSlides.length, setPresentIdx]);
  const shortenPresentation = () => {
    const guarded = guardStalePitchSlidesForDelivery(resolvedDeck, sheet).slides;
    setRoute({ ...finishInTwoMinutes(guarded, presentableEntries.map(entry => entry.sourceIndex), safePresentIdx, route),
      shortenedSeconds: presentTimerStore.getSnapshot().seconds });
  };
  // Capture the rendered raw page, before delivery guards create a projection.
  const presentSourceTarget = useMemo(() => presentSourceIndex === undefined ? undefined
    : capturePitchSlideTarget(doc, sheet.id, resolvedDeck, presentSourceIndex),
  [doc, sheet.id, resolvedDeck, presentSourceIndex]);

  const closeOverview = useCallback(() => {
    setOverviewGridOpen(false);
    overviewTriggerRef.current?.focus({ preventScroll: true });
  }, []);
  const toggleOverview = () => {
    setProposalView("slide");
    if (overviewGridOpen) closeOverview();
    else setOverviewGridOpen(true);
  };
  const closePresentNotes = useCallback(() => {
    setPresentNotesOpen(false);
    notesTriggerRef.current?.focus({ preventScroll: true });
  }, []);
  const togglePresentNotes = () => {
    if (presentNotesOpen) closePresentNotes();
    else setPresentNotesOpen(true);
  };

  useEffect(() => {
    if (mode !== "studio" || !overviewGridOpen) return;
    const frame = requestAnimationFrame(() => {
      const selected = studioOverviewRef.current?.querySelector<HTMLButtonElement>("[aria-current='true']");
      selected?.focus({ preventScroll: true });
      selected?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [mode, overviewGridOpen]);

  const enterPresentation = () => {
    if (presentableSlides.length === 0) return;
    const index = presentableEntries.findIndex(entry => entry.sourceIndex === safeSlideIdx);
    setPresentIdx(Math.max(0, index));
    setOverviewGridOpen(false);
    setMode("present");
  };
  const startRoute = (next: PresentationRoute) => {
    if (!next.pages.length) return;
    setDirectorOpen(false);
    setMeetingReview(null);
    setRoute(next);
    setPresentIdx(0);
    setOverviewGridOpen(false);
    setMapBranchId(undefined);
    setPresentPanel(next.kind === "explore" ? "map" : null);
    setMode("present");
  };
  const leavePresentation = useCallback(() => {
    closePresenter();
    setRoute(null);
    setMapBranchId(undefined);
    setPresentPanel(null);
    const index = presentableEntries[safePresentIdx]?.sourceIndex;
    if (index !== undefined) setSlideIdx(index);
    setMode("studio");
  }, [closePresenter, presentableEntries, safePresentIdx]);

  // Clear slide-scoped transient overlays when navigating to a different slide so
  // pending proposals never silently lock other slides read-only and gap closures stay fresh.
  useEffect(() => {
    if (requestSlideRef.current && (mode !== "studio" || requestSlideRef.current.sheetId !== sheet.id || requestSlideRef.current.slideIndex !== safeSlideIdx)) {
      cancelAiRequest();
    }
    setPendingSlideProposal((prev) => (mode !== "studio" || (prev && (prev.target.sheetId !== sheet.id || prev.target.slideIndex !== safeSlideIdx)) ? null : prev));
    setGapResearch(null);
    dismissImagePicker();
    setWriteBackOpen(false);
    setManualEditNotice(null);
  }, [sheet.id, safeSlideIdx, mode, cancelAiRequest, dismissImagePicker]);

  useEffect(() => {
    mountedRef.current = true;
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    requestAnimationFrame(() => rootRef.current?.focus({ preventScroll: true }));
    return () => {
      mountedRef.current = false;
      presentTimerStore.stopSession();
      if (brandAccentTimerRef.current) {
        clearTimeout(brandAccentTimerRef.current);
        brandAccentTimerRef.current = null;
      }
      abortRef.current?.abort();
      abortRef.current = null;
      if (returnFocusRef.current?.isConnected) {
        returnFocusRef.current.focus({ preventScroll: true });
      }
    };
  }, [presentTimerStore]);

  // Presentation elapsed timer (isolated inside presentTimerStore so 1Hz ticks do not re-render PitchOverlayContent)
  useEffect(() => {
    if (mode !== "present") {
      presentTimerStore.stopSession();
      setPresentBlackout(false);
      setOverviewGridOpen(false);
      return;
    }
    presentTimerStore.startSession();
    return () => {
      presentTimerStore.stopSession();
    };
  }, [mode, presentTimerStore]);

  // Close custom toolbar menus on outside pointerdown
  useEffect(() => {
    if (!themeMenuOpen && !archetypeMenuOpen && !aiMenuOpen && !addMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menusRef.current && e.target instanceof Node && !menusRef.current.contains(e.target)) {
        setThemeMenuOpen(false);
        setArchetypeMenuOpen(false);
        setAiMenuOpen(false);
      }
      if (addMenuOpen && e.target instanceof HTMLElement && !e.target.closest("[data-pitch-add-menu]")) {
        setAddMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [themeMenuOpen, archetypeMenuOpen, aiMenuOpen, addMenuOpen]);

  // Persist deck ONLY on explicit user edit / AI synthesis confirm
  const rejectPitchSave = useCallback((message: string) => {
    lastSaveErrorRef.current = message;
    if (mountedRef.current) setAiError(message);
    return false;
  }, []);
  const rejectStaleEdit = useCallback(() => {
    return rejectPitchSave(t.rejections.STALE_PITCH_EDIT);
  }, [rejectPitchSave, t.rejections.STALE_PITCH_EDIT]);
  const canEditTarget = useCallback((target: PitchSlideTarget | undefined): target is PitchSlideTarget => {
    const active = currentTargetRef.current;
    return Boolean(target && active && target.owner === active.owner &&
      target.sheetId === active.sheetId && target.slideIndex === active.slideIndex &&
      isPitchSlideTargetCurrent(target, storeApi.getState().doc));
  }, [storeApi]);
  const applyImageSelection = (picker: ImagePickerTrigger, selection: Parameters<ImagePickerTrigger["applySelection"]>[0]): boolean => {
    if (readOnlyRef.current || deckStreamingRef.current || !mountedRef.current) return false;
    if (activeImagePickerRef.current !== picker || !canEditTarget(imagePickerTargetRef.current)) {
      setImageUploadError(t.rejections.STALE_PITCH_EDIT);
      return false;
    }
    const saved = picker.applySelection(selection);
    return saved;
  };
  const persistDeck = useCallback(
    (nextDeck: PitchDeckV2, coalesceKey?: string, extraAssets?: Record<string, InlineAsset>, sourceSlideIndices?: readonly (number | null)[], edit?: { proposal?: PendingSlideProposal; sourceEditor?: boolean }): boolean => {
      lastSaveErrorRef.current = null;
      if (readOnlyRef.current || !mountedRef.current) return rejectPitchSave(t.pitch.sourceEditor.readOnly);
      if (pendingSlideProposalRef.current && edit?.proposal !== pendingSlideProposalRef.current) return rejectPitchSave(t.pitch.scriptPreview.editLocked);
      if (sourceEditorSessionRef.current && !edit?.sourceEditor) return rejectPitchSave(t.pitch.sourceEditor.saveRejected);
      const liveDoc = storeApi.getState().doc;
      if (liveDoc !== doc) return rejectStaleEdit();
      const sourceIndices = sourceSlideIndices ?? getPitchSourceSlideIndices(sheet.pitchDeck, nextDeck);
      // Include the persistence timestamp in the same schema/byte-budget check
      // used by the reducer before dismissing an unsaved AI draft or proposal.
      const parsed = PitchDeckV2Schema.safeParse({ ...nextDeck, updatedAt: new Date().toISOString() });
      if (!parsed.success) {
        return rejectPitchSave(t.rejections.INVALID_PITCH_DECK);
      }
      const rejection = dispatch(
        {
          type: "sheet/setPitchDeck",
          sheetId: sheet.id,
          pitchDeck: parsed.data,
          expectedDeck: sheet.pitchDeck ?? null,
          sourceSlideIndices: sourceIndices,
          ...(extraAssets ? { assets: extraAssets } : {}),
        },
        coalesceKey ? { coalesceKey } : undefined,
      );
      if (rejection) {
        return rejectPitchSave(t.rejections[rejection.code]);
      }
      // Bulk edits (including hide/reorder) supersede a slide's old AI snapshot.
      // Deck synthesis has no slide-scoped owner and keeps its completion path.
      if (requestSlideRef.current) cancelAiRequest();
      setPendingSlideProposal(null);
      setAiError(null);
      return true;
    },
    [dispatch, doc, sheet.id, sheet.pitchDeck, storeApi, rejectStaleEdit, rejectPitchSave, cancelAiRequest, t.rejections, t.pitch.sourceEditor, t.pitch.scriptPreview.editLocked],
  );

  const handlePatchCurrentSlide = useCallback(
    (patch: Partial<PitchSlideV2>, opts?: { coalesceKey?: string; target?: PitchSlideTarget; asset?: InlineAsset; sourceEditor?: boolean; manualContent?: boolean; verificationNotice?: string }): boolean => {
      lastSaveErrorRef.current = null;
      if (readOnlyRef.current || deckStreamingRef.current || !mountedRef.current) return rejectPitchSave(t.pitch.sourceEditor.readOnly);
      if (pendingSlideProposalRef.current) return rejectPitchSave(t.pitch.scriptPreview.editLocked);
      if (sourceEditorSessionRef.current && !opts?.sourceEditor) return rejectPitchSave(t.pitch.sourceEditor.saveRejected);
      const target = opts?.target ?? currentTarget;
      if (!canEditTarget(target)) return rejectStaleEdit();
      let verificationNotice = opts?.verificationNotice;
      if (opts?.manualContent) {
        const prepared = prepareManualPitchPatch(target.slide, patch, describePitchManualChanges(target.slide, patch), {
          verificationNotice: t.pitch.sourceEditor.manualNotice,
          warningCapacity: t.pitch.sourceEditor.warningCapacity,
        });
        if (prepared.kind === "invalid") return rejectPitchSave(prepared.message);
        patch = prepared.patch;
        verificationNotice = prepared.verificationNotice;
        if (Object.keys(patch).length === 0) return true;
      }
      const latestDeck = target.persistedDeck ?? resolvedDeck;
      const updatedAt = new Date().toISOString();
      if (target.persistedDeck) {
        const rejection = dispatch(
          {
            type: "sheet/updatePitchSlide",
            sheetId: sheet.id,
            slideId: target.slide.slideId,
            slideIndex: target.slideIndex,
            expectedDeck: target.persistedDeck,
            patch,
            updatedAt,
            ...(opts?.asset ? { asset: opts.asset } : {}),
          },
          opts?.coalesceKey ? { coalesceKey: opts.coalesceKey } : undefined,
        );
        if (rejection) {
          return rejectPitchSave(t.rejections[rejection.code]);
        }
        // Only a saved edit supersedes an AI snapshot. Failed edits retain
        // both the draft input and any existing proposal for review.
        if (requestSlideRef.current) cancelAiRequest();
        setPendingSlideProposal(null);
        setAiError(null);
        if (verificationNotice) setManualEditNotice(verificationNotice);
        return true;
      } else {
        const nextSlides = latestDeck.slides.map((s, index) =>
          index === target.slideIndex ? { ...s, ...patch, userEdited: true } : s,
        );
        const saved = persistDeck(
          {
            ...latestDeck,
            mode: latestDeck.mode === "ai_synthesized" ? "hybrid_edited" : latestDeck.mode,
            slides: nextSlides,
          },
          opts?.coalesceKey,
          opts?.asset ? { [opts.asset.resourceId]: opts.asset } : undefined,
          undefined,
          { sourceEditor: opts?.sourceEditor },
        );
        if (saved && verificationNotice) setManualEditNotice(verificationNotice);
        return saved;
      }
    },
    [currentTarget, resolvedDeck, canEditTarget, rejectStaleEdit, rejectPitchSave, sheet.id, dispatch, persistDeck, cancelAiRequest, t.rejections, t.pitch.sourceEditor, t.pitch.scriptPreview.editLocked],
  );

  const readLiveDocument = useCallback(() => storeApi.getState().doc, [storeApi]);
  const openSourceEditor = (initialSection: "slide" | "notes", trigger: HTMLElement) => {
    if (deckStreaming || slideOpLoading || pendingSlideProposal || gapResearch?.loading || imageUploadBusy || !currentTarget) return;
    // A failed inline blur retains its draft. Resolve it before opening a second editor.
    const inlineDraft = rootRef.current?.querySelector<HTMLElement>("[data-pitch-inline-editor]");
    if (inlineDraft) { inlineDraft.focus({ preventScroll: true }); return; }
    const liveDoc = storeApi.getState().doc;
    // Use the rendered source snapshot. Recapturing the same numeric position
    // from a concurrently reordered deck could open a different page.
    const target = currentTargetRef.current;
    if (!target || target.slideIndex !== safeSlideIdx || !isPitchSlideTargetCurrent(target, liveDoc)) { rejectStaleEdit(); return; }
    setAiError(null);
    setSourceEditorSession({ target, initialMode: readOnly ? "view" : "edit", initialSection, returnFocusTo: trigger });
  };

  const openPresentSourceReader = (trigger: HTMLElement) => {
    if (mode !== "present" || deckStreaming || sourceEditorSessionRef.current) return;
    const target = presentSourceTarget;
    if (!target || target.slideIndex !== presentSourceIndex || target.slide !== activePresentSlide ||
      !isPitchSlideTargetCurrent(target, storeApi.getState().doc)) { rejectStaleEdit(); return; }
    setAiError(null);
    setSourceEditorSession({ target, initialMode: "view", initialSection: "slide", returnFocusTo: trigger });
  };

  const handleSelectTheme = (themeId: PresentationThemeId) => {
    if (deckStreaming || pendingSlideProposalRef.current) return;
    setThemeMenuOpen(false);
    setPreviewThemeId(themeId);
    if (!readOnly && sheet.pitchDeck) {
      persistDeck({
        ...resolvedDeck,
        theme: { ...resolvedDeck.theme, themeId },
      });
    }
  };

  const handleSelectBrandAccent = (accent: string | undefined, opts?: { debounce?: boolean }) => {
    if (deckStreaming || pendingSlideProposalRef.current) return;
    setPreviewBrandAccent(accent ?? null);
    if (brandAccentTimerRef.current) {
      clearTimeout(brandAccentTimerRef.current);
      brandAccentTimerRef.current = null;
    }
    if (readOnly) return;
    const commitAccent = () => {
      if (readOnlyRef.current || deckStreamingRef.current) return;
      const latest = latestDeckRef.current;
      const nextTheme = {
        ...latest.theme,
        themeId: previewThemeId ?? latest.theme.themeId,
      };
      if (accent) {
        nextTheme.brandAccent = accent;
      } else {
        delete nextTheme.brandAccent;
      }
      persistDeck(
        {
          ...latest,
          theme: nextTheme,
        },
        `pitch-brand-accent:${sheet.id}`,
      );
    };
    if (opts?.debounce) {
      brandAccentTimerRef.current = setTimeout(() => {
        brandAccentTimerRef.current = null;
        commitAccent();
      }, 220);
    } else {
      commitAccent();
    }
  };

  const handleSwitchArchetype = (target: SlideArchetype) => {
    setArchetypeMenuOpen(false);
    if (readOnly || !currentSlide || currentSlide.archetype === target) return;
    const converted = convertSlideArchetype(currentSlide, target, locale);
    handlePatchCurrentSlide({
      archetype: converted.archetype,
      variant: converted.variant,
      blocks: converted.blocks,
      speakerNotes: converted.speakerNotes,
      userEdited: true,
    });
  };

  const handleSwitchVariant = (variantId: string) => {
    setArchetypeMenuOpen(false);
    if (readOnly || !currentSlide || currentSlide.variant === variantId) return;
    handlePatchCurrentSlide({
      variant: variantId,
      userEdited: true,
    });
  };

  const persistDeckRef = useRef(persistDeck);
  persistDeckRef.current = persistDeck;
  const sheetPitchDeckRef = useRef(sheet.pitchDeck);
  sheetPitchDeckRef.current = sheet.pitchDeck;

  const handleSelectSlideThumb = useCallback((idx: number) => {
    setSlideIdx(idx);
    if (typeof window !== "undefined" && window.innerWidth < 768) {
      setRailOpen(false);
    }
  }, []);

  const handleToggleSlideHidden = useCallback((idx: number) => {
    if (readOnlyRef.current || deckStreamingRef.current) return;
    const curDeck = latestDeckRef.current;
    const curSlides = curDeck.slides;
    const target = curSlides[idx];
    if (!target) return;
    const nextSlides = curSlides.map((s, i) => (i === idx ? { ...s, hidden: !s.hidden, userEdited: true } : s));
    persistDeckRef.current(
      { ...curDeck, slides: nextSlides },
      undefined,
      undefined,
      sheetPitchDeckRef.current ? curSlides.map((_, index) => index) : undefined,
    );
  }, []);

  const handleAddSlide = (templateId: QuickSlideTemplateId = "structured-list") => {
    setAddMenuOpen(false);
    if (readOnly || deckStreaming || slides.length >= 30) return;
    const isZh = isChineseLocale(locale);
    const baseCommon = {
      slideId: generateId("slide"),
      scqaStage: "evidence" as const,
      eyebrow: t.pitch.customSlideEyebrow,
      headline: t.pitch.newSlideTitle,
      headlineEpistemic: "synthesis" as const,
      subheadline: t.pitch.newSlideSubtitle,
      speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
      sourceTopicIds: [],
      sourceHashes: {},
      userEdited: true,
    };
    let newSlide: PitchSlideV2;
    switch (templateId) {
      case "bento-grid":
        newSlide = {
          ...baseCommon,
          archetype: "bento-grid",
          variant: "bento-1+2",
          blocks: [
            {
              kind: "cards",
              id: generateId("blk"),
              items: [1, 2, 3].map((n) => ({
                id: generateId("card"),
                title: isZh ? `核心亮点 ${n}` : `Key Pillar ${n}`,
                badge: `0${n}`,
                span: n === 1 ? 2 : 1,
                body: {
                  text: t.pitch.newPointDetail,
                  epistemic: "synthesis",
                  sourceRefs: [],
                },
              })),
            },
          ],
        };
        break;
      case "comparison-matrix":
        newSlide = {
          ...baseCommon,
          archetype: "comparison-matrix",
          variant: "structured-table",
          blocks: [
            {
              kind: "table",
              id: generateId("blk"),
              tableRole: "comparison",
              columns: isZh ? ["备选方案", "核心优势", "风险与成本"] : ["Option", "Strength", "Trade-off"],
              rows: [
                {
                  highlight: true,
                  cells: [
                    { text: isZh ? "方案 A（推荐）" : "Option A (Recommended)", epistemic: "synthesis", sourceRefs: [] },
                    { text: t.pitch.newPointDetail, epistemic: "synthesis", sourceRefs: [] },
                    { text: "—", epistemic: "synthesis", sourceRefs: [] },
                  ],
                },
                {
                  cells: [
                    { text: isZh ? "方案 B" : "Option B", epistemic: "synthesis", sourceRefs: [] },
                    { text: t.pitch.newPointDetail, epistemic: "synthesis", sourceRefs: [] },
                    { text: "—", epistemic: "synthesis", sourceRefs: [] },
                  ],
                },
              ],
            },
          ],
        };
        break;
      case "timeline-roadmap":
        newSlide = {
          ...baseCommon,
          archetype: "timeline-roadmap",
          variant: "horizontal-stepper",
          scqaStage: "action",
          blocks: [
            {
              kind: "timeline",
              id: generateId("blk"),
              items: [1, 2, 3].map((n) => ({
                step: `0${n}`,
                timeframe: `Phase ${n}`,
                title: isZh ? `阶段里程碑 ${n}` : `Milestone ${n}`,
                detail: { text: t.pitch.newPointDetail, epistemic: "synthesis", sourceRefs: [] },
              })),
            },
          ],
        };
        break;
      case "kpi-scorecard":
        newSlide = {
          ...baseCommon,
          archetype: "kpi-scorecard",
          variant: "3-up-hero",
          blocks: [
            {
              kind: "cards",
              id: generateId("blk"),
              items: [1, 2, 3].map((n) => ({
                id: generateId("card"),
                title: isZh ? `关键指标 ${n}` : `Key Metric ${n}`,
                badge: `KPI 0${n}`,
                metric: { value: "TBD", delta: "+0%" },
                body: { text: t.pitch.newPointDetail, epistemic: "placeholder", sourceRefs: [] },
              })),
            },
          ],
        };
        break;
      case "section-divider":
        newSlide = {
          ...baseCommon,
          archetype: "section-divider",
          variant: "big-number",
          eyebrow: String(safeSlideIdx + 2).padStart(2, "0"),
          headline: isZh ? "下一章节主题" : "Next Section Title",
          subheadline: isZh ? "提炼承上启下的章节导语" : "Brief transition framing for the upcoming section",
          blocks: [],
        };
        break;
      default:
        newSlide = {
          ...baseCommon,
          archetype: "structured-list",
          variant: "clean-list",
          blocks: [
            {
              kind: "bullets",
              id: generateId("blk"),
              items: [
                {
                  lead: t.pitch.newPointLead,
                  detail: {
                    text: t.pitch.newPointDetail,
                    epistemic: "synthesis",
                    sourceRefs: [],
                  },
                },
              ],
            },
          ],
        };
        break;
    }
    const insertAt = safeSlideIdx + 1;
    const nextSlides = [...slides.slice(0, insertAt), newSlide, ...slides.slice(insertAt)];
    if (persistDeck({ ...resolvedDeck, slides: nextSlides })) setSlideIdx(insertAt);
  };

  const handleDuplicateSlide = useCallback((idx: number) => {
    if (readOnlyRef.current || deckStreamingRef.current) return;
    const curDeck = latestDeckRef.current;
    const curSlides = curDeck.slides;
    if (curSlides.length >= 30) return;
    const target = curSlides[idx];
    if (!target) return;
    const copy = cloneSlideWithFreshIds(target);
    const nextSlides = [...curSlides.slice(0, idx + 1), copy, ...curSlides.slice(idx + 1)];
    if (persistDeckRef.current({ ...curDeck, slides: nextSlides })) setSlideIdx(idx + 1);
  }, []);

  const handleDeleteSlide = useCallback((idx: number) => {
    if (readOnlyRef.current || deckStreamingRef.current) return;
    const curDeck = latestDeckRef.current;
    const curSlides = curDeck.slides;
    if (curSlides.length <= 1) return;
    const nextSlides = curSlides.filter((_, i) => i !== idx);
    if (persistDeckRef.current({ ...curDeck, slides: nextSlides })) {
      setSlideIdx((prev) => Math.max(0, Math.min(idx < prev ? prev - 1 : prev, nextSlides.length - 1)));
    }
  }, []);

  const slideCount = slides.length;
  const thumbSortableItems = useMemo(
    () => Array.from({ length: slideCount }, (_, index) => `slide:${index}`),
    [slideCount],
  );
  const thumbStaleLabels = useMemo(
    () => ({ updated: t.pitch.staleUpdated, deleted: t.pitch.staleDeleted }),
    [t.pitch.staleUpdated, t.pitch.staleDeleted],
  );
  const thumbActionLabels = useMemo(
    () => ({
      drag: t.pitch.dragSlide,
      duplicate: t.pitch.duplicateSlide,
      del: t.pitch.deleteSlide,
      hide: t.pitch.hideSlide,
      show: t.pitch.showSlide,
    }),
    [
      t.pitch.dragSlide,
      t.pitch.duplicateSlide,
      t.pitch.deleteSlide,
      t.pitch.hideSlide,
      t.pitch.showSlide,
    ],
  );

  const thumbsReadOnly = readOnly || deckStreaming || Boolean(pendingSlideProposal);
  const keyboardDrag = useSlideRailKeyboardSensor(railOpen && mode === "studio" && !thumbsReadOnly);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    keyboardDrag.sensor,
  );

  const handleThumbDragEnd = (event: DragEndEvent) => {
    if (thumbsReadOnly) return;
    const { active } = event;
    const over = keyboardDrag.dropTarget(event.over);
    if (!over || active.id === over.id) return;
    if (dragDeckRef.current !== resolvedDeck) { rejectStaleEdit(); return; }
    const oldIndex = slides.findIndex((_, index) => `slide:${index}` === active.id);
    const newIndex = slides.findIndex((_, index) => `slide:${index}` === over.id);
    if (oldIndex < 0 || newIndex < 0) return;
    const reordered = arrayMove(slides, oldIndex, newIndex);
    if (persistDeck({ ...resolvedDeck, slides: reordered })) {
      setSlideIdx(newIndex);
      keyboardDrag.focusDropTarget();
    }
  };

  const buildCombinedContextNotes = (): string | undefined => {
    if (sourceSession) return undefined;
    const gapNotes = Object.entries(gapFills)
      .filter(([, v]) => v.trim().length > 0)
      .map(([, v]) => `- ${v.trim()}`)
      .join("\n");
    const combined = [contextBooster.trim(), gapNotes, researchContextNotes?.trim() ?? ""]
      .filter(Boolean)
      .join("\n\n");
    return combined || undefined;
  };

  const handleSmartCompile = () => {
    if (pendingSlideProposalRef.current || sourceEditorSessionRef.current) return;
    cancelPendingEdits();
    cancelAiRequest();
    setAiError(null);
    setStreamingDeck(null);
    const compiled = compileSmartPitchDeck(doc, {
      sheetId: sheet.id,
      locale,
      appearance,
      themeId: previewThemeId ?? activeTheme.id,
    });
    const nextDeck: PitchDeckV2 = effectiveBrandAccent
      ? { ...compiled, theme: { ...compiled.theme, brandAccent: effectiveBrandAccent } }
      : compiled;
    if (!readOnly && sheet.pitchDeck) {
      if (!persistDeck(nextDeck)) return;
    }
    setSlideIdx(0);
    setMode("studio");
  };

  const handleGenerateStoryboard = async () => {
    if (!hasAi || !aiRuntime?.transport || readOnly || !intent) return;
    cancelAiRequest();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    requestSourceTaskRef.current = sourceSessionRef.current?.task ?? null;
    setAiError(null);
    setOutlineLoading(true);
    try {
      const nextOutline = await generatePitchOutline({
        transport: aiRuntime.transport,
        doc,
        sheetId: sheet.id,
        intent: sourceIntent({ ...intent, language: intent.language ?? locale }),
        contextNotes: buildCombinedContextNotes(),
        ...sourceOptions(),
        locale,
        signal: ctrl.signal,
      });
      if (!ownsAiRequest(ctrl) || ctrl.signal.aborted) return;
      setOutline(nextOutline);
      aiRuntime.onRefreshConfig?.();
    } catch (err) {
      if (!ownsAiRequest(ctrl)) return;
      if (!isAbortError(err, ctrl.signal)) {
        setAiError(err instanceof Error && err.message ? err.message : t.pitch.aiErrorFallback);
      }
    } finally {
      if (ownsAiRequest(ctrl)) {
        setOutlineLoading(false);
        abortRef.current = null;
      }
    }
  };

  const handleGenerateDeck = async () => {
    if (!hasAi || !aiRuntime?.transport || !outline || readOnly || !intent) return;
    cancelPendingEdits();
    cancelAiRequest();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    requestSourceTaskRef.current = sourceSessionRef.current?.task ?? null;
    setAiError(null);
    setDeckStreaming(true);
    setStreamProgress({ done: 0, total: outline.slides.length });

    const liveSlides: PitchSlideV2[] = [];
    const now = new Date().toISOString();
    const baseDraft: PitchDeckV2 = {
      version: 2,
      deckId: generateId("deck"),
      title: outline.deckTitle,
      subtitle: outline.deckSubtitle,
      governingThought: outline.governingThought,
      mode: "ai_synthesized",
      intent: sourceIntent({ ...intent, language: intent.language ?? locale }),
      theme: {
        themeId: activeTheme.id,
        ...(effectiveBrandAccent ? { brandAccent: effectiveBrandAccent } : {}),
        showEpistemicBadges: showBadges,
      },
      slides: [],
      generatedAt: now,
    };
    const keepStoppedDraft = () => {
      const partial = liveSlides.filter(Boolean);
      if (partial.length === 0) {
        setStreamingDeck(null);
        return;
      }
      const draft = { ...baseDraft, slides: partial };
      try {
        const prepared = prepareGeneratedPitchDeck(draft, locale);
        if (persistDeck(prepared)) {
          setStreamingDeck(null);
          setMode("studio");
        }
      } catch (error) {
        setStreamingDeck(draft);
        setAiError(`${t.rejections.INVALID_PITCH_DECK} ${error instanceof Error ? error.message : t.pitch.aiErrorFallback}`);
      }
    };

    try {
      const finalDeck = await synthesizePitchDeck({
        transport: aiRuntime.transport,
        doc,
        sheetId: sheet.id,
        outline,
        intent: sourceIntent({ ...intent, language: intent.language ?? locale }),
        contextNotes: buildCombinedContextNotes(),
        ...sourceOptions(),
        themeId: activeTheme.id,
        ...(effectiveBrandAccent ? { brandAccent: effectiveBrandAccent } : {}),
        showEpistemicBadges: showBadges,
        locale,
        signal: ctrl.signal,
        onWebContext: (ctx) => {
          if (!ownsAiRequest(ctrl) || ctrl.signal.aborted || ctx.images.length === 0) return;
          setDiscoveredWebImages((prev) => {
            const seen = new Set(prev.map((img) => img.imageUrl));
            const added = ctx.images.filter((img) => !seen.has(img.imageUrl));
            return added.length > 0 ? [...added, ...prev].slice(0, 24) : prev;
          });
        },
        onSlide: (slide, idx, total) => {
          if (!ownsAiRequest(ctrl) || ctrl.signal.aborted) return;
          liveSlides[idx] = slide;
          const compact = liveSlides.filter(Boolean);
          setStreamProgress({ done: compact.length, total });
          setStreamingDeck({ ...baseDraft, slides: compact });
          if (compact.length === 1) {
            setMode("studio");
            setSlideIdx(0);
          }
        },
      });
      if (!ownsAiRequest(ctrl)) return;
      if (ctrl.signal.aborted) {
        keepStoppedDraft();
        return;
      }
      if (persistDeck(finalDeck)) {
        setStreamingDeck(null);
        setMode("studio");
        setSlideIdx(0);
        aiRuntime.onRefreshConfig?.();
      }
    } catch (err) {
      if (!ownsAiRequest(ctrl)) return;
      if (isAbortError(err, ctrl.signal)) {
        keepStoppedDraft();
      } else {
        const completePreview = liveSlides.filter(Boolean).length === outline.slides.length;
        if (!completePreview) setStreamingDeck(null);
        const reason = err instanceof Error && err.message ? err.message : t.pitch.aiErrorFallback;
        setAiError(completePreview ? `${t.rejections.INVALID_PITCH_DECK} ${reason}` : reason);
      }
    } finally {
      if (ownsAiRequest(ctrl)) {
        setDeckStreaming(false);
        abortRef.current = null;
      }
    }
  };

  const handleRunSlideOp = async (slideOp: PitchSlideOp, targetArchetype?: SlideArchetype) => {
    setAiMenuOpen(false);
    if (pendingSlideProposalRef.current || sourceEditorSessionRef.current) return;
    const inlineDraft = rootRef.current?.querySelector<HTMLElement>("[data-pitch-inline-editor]");
    if (inlineDraft) { inlineDraft.focus({ preventScroll: true }); return; }
    if (!hasAi || !aiRuntime?.transport || !currentSlide || !currentTarget || readOnly || deckStreaming) return;
    cancelAiRequest();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    requestSourceTaskRef.current = sourceSessionRef.current?.task ?? null;
    const targetSlideId = currentSlide.slideId;
    requestSlideRef.current = currentTarget;
    const beforeSnapshot = currentSlide;
    const resolvedTargetArchetype: SlideArchetype | undefined =
      slideOp === "switch_archetype"
        ? targetArchetype ??
          getCompatibleArchetypes(currentSlide.archetype, currentSlide).find(
            (a) => a !== currentSlide.archetype,
          ) ??
          (currentSlide.archetype === "bento-grid" ? "structured-list" : "bento-grid")
        : targetArchetype;
    setAiError(null);
    setSlideOpLoading(true);
    try {
      const res = await runPitchSlideOp({
        transport: aiRuntime.transport,
        doc,
        sheetId: sheet.id,
        deck: sourceSession ? { ...latestDeckRef.current, intent: sourceIntent(latestDeckRef.current.intent ?? defaultPitchIntentForSheet(doc, sheet.id, locale)) } : latestDeckRef.current,
        slideId: targetSlideId,
        slideIndex: currentTarget.slideIndex,
        slideOp,
        targetAudience: (intent ?? defaultPitchIntentForSheet(doc, sheet.id, locale)).audience,
        ...(resolvedTargetArchetype ? { targetArchetype: resolvedTargetArchetype } : {}),
        contextNotes: buildCombinedContextNotes(),
        ...sourceOptions(),
        locale,
        signal: ctrl.signal,
        onWebContext: (ctx) => {
          if (!ownsAiRequest(ctrl) || ctrl.signal.aborted || ctx.images.length === 0) return;
          setDiscoveredWebImages((prev) => {
            const seen = new Set(prev.map((img) => img.imageUrl));
            const added = ctx.images.filter((img) => !seen.has(img.imageUrl));
            return added.length > 0 ? [...added, ...prev].slice(0, 24) : prev;
          });
        },
      });
      if (!ownsAiRequest(ctrl) || ctrl.signal.aborted) return;
      // Non-destructive diff preview: let user inspect Before <-> After and Accept or Discard
      if (!canEditTarget(currentTarget) || storeApi.getState().doc !== doc) { rejectStaleEdit(); return; }
      const retained = retainManualSourceReview(beforeSnapshot, res.slide, {
        verificationNotice: t.pitch.sourceEditor.manualNotice,
        warningCapacity: t.pitch.sourceEditor.warningCapacity,
      });
      const qaBefore = latestDeckRef.current.qaBrief;
      const qaAfter = res.qaAdditions?.length ? [...(qaBefore ?? []), ...res.qaAdditions] : qaBefore;
      const saveError = retained.kind === "invalid" ? retained.message
        : (qaAfter?.length ?? 0) > 12 ? t.pitch.scriptPreview.qaCapacity : undefined;
      setPendingSlideProposal({
        slideId: targetSlideId,
        target: currentTarget,
        op: slideOp,
        before: beforeSnapshot,
        after: retained.slide,
        qaAdditions: res.qaAdditions,
        qaBefore,
        qaAfter,
        ...(saveError ? { saveError } : {}),
      });
      setDiffViewMode("after");
      setProposalView(slideOp === "expand_speaker_script" ? "script" : "slide");
      setOverviewGridOpen(false);
      if (slideOp === "expand_speaker_script") {
        setDrawerOpen(false);
        requestAnimationFrame(() => scriptComparisonRef.current?.focus({ preventScroll: true }));
      }
      aiRuntime.onRefreshConfig?.();
    } catch (err) {
      if (!ownsAiRequest(ctrl)) return;
      if (!isAbortError(err, ctrl.signal)) {
        setAiError(err instanceof Error && err.message ? err.message : t.pitch.aiErrorFallback);
      }
    } finally {
      if (ownsAiRequest(ctrl)) {
        setSlideOpLoading(false);
        abortRef.current = null;
        requestSlideRef.current = null;
      }
    }
  };

  const handleAcceptSlideProposal = () => {
    if (!isSourceScopeCurrent()) { cancelAiRequest(); setAiError(t.sourceTask.restore); return; }
    if (!pendingSlideProposal || pendingSlideProposal.saveError || readOnly || deckStreaming) return;
    if (!canEditTarget(pendingSlideProposal.target) || pendingSlideProposal.target.document !== storeApi.getState().doc) { rejectStaleEdit(); return; }
    const latestDeck = latestDeckRef.current;
    const mergedQa = pendingSlideProposal.qaAfter;
    const nextSlides = latestDeck.slides.map((s, index) =>
      index === pendingSlideProposal.target.slideIndex ? pendingSlideProposal.after : s,
    );
    const saved = persistDeck({
      ...latestDeck,
      mode: "hybrid_edited",
      slides: nextSlides,
      ...(mergedQa ? { qaBrief: mergedQa } : {}),
    }, undefined, undefined, latestDeck.slides.map((_, index) => pendingSlideProposal.target.persistedDeck ? index : null), { proposal: pendingSlideProposal });
    if (!saved) return;
    if (pendingSlideProposal.qaAdditions?.length) {
      setDrawerOpen(true);
      setDrawerTab("qa");
    }
    setPendingSlideProposal(null);
  };

  const handleTriggerGapResearch = useCallback(
    async (trigger: GapResearchTrigger) => {
      if (!canResearchGap) return;
      if (pendingSlideProposalRef.current || sourceEditorSessionRef.current) return;
      if (!hasAi || !aiRuntime?.transport || !currentSlide || !currentTarget || readOnly || deckStreaming) return;
      cancelAiRequest();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      requestSourceTaskRef.current = sourceSessionRef.current?.task ?? null;
      requestSlideRef.current = currentTarget;
      gapResearchOpenerRef.current =
        typeof document !== "undefined" && document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      setAiError(null);
      setGapResearch({ trigger, target: currentTarget, loading: true });
      try {
        const result = await researchPitchGap({
          transport: aiRuntime.transport,
          doc,
          sheetId: sheet.id,
          deck: sourceSession ? { ...latestDeckRef.current, intent: sourceIntent(latestDeckRef.current.intent ?? defaultPitchIntentForSheet(doc, sheet.id, locale)) } : latestDeckRef.current,
          slideId: currentSlide.slideId,
          slideIndex: currentTarget.slideIndex,
          blockId: trigger.blockId,
          gapPrompt: trigger.gapPrompt,
          ...sourceOptions(),
          targetTopicId: trigger.targetTopicId,
          locale,
          signal: ctrl.signal,
        });
        if (!ownsAiRequest(ctrl) || ctrl.signal.aborted) return;
        if (!canEditTarget(currentTarget) || storeApi.getState().doc !== doc) {
          setGapResearch({ trigger, target: currentTarget, loading: false, error: t.rejections.STALE_PITCH_EDIT });
          return;
        }
        setGapResearch({ trigger, target: currentTarget, loading: false, result });
        aiRuntime.onRefreshConfig?.();
      } catch (err) {
        if (!ownsAiRequest(ctrl)) return;
        if (isAbortError(err, ctrl.signal)) {
          setGapResearch(null);
        } else {
          setGapResearch({
            trigger,
            target: currentTarget,
            loading: false,
            error: err instanceof Error && err.message ? err.message : t.pitch.aiErrorFallback,
          });
        }
      } finally {
        if (ownsAiRequest(ctrl)) {
          abortRef.current = null;
          requestSlideRef.current = null;
        }
      }
    },
    [aiRuntime, currentSlide, currentTarget, canEditTarget, storeApi, readOnly, deckStreaming, doc, sheet.id, locale, t.pitch.aiErrorFallback, t.rejections.STALE_PITCH_EDIT, cancelAiRequest, ownsAiRequest, canResearchGap, hasAi, sourceSession, sourceOptions, sourceIntent],
  );

  const openWriteBackReview = (extraCitations?: PitchGapResearchResult["citations"]) => {
    if (pendingSlideProposalRef.current || sourceEditorSessionRef.current) return;
    if (!currentSlide || !currentTarget || readOnly || deckStreaming) return;
    if (extraCitations?.length && gapResearch && (!canEditTarget(gapResearch.target) || gapResearch.target.document !== storeApi.getState().doc)) {
      rejectStaleEdit();
      return;
    }
    const proposals = buildSlideWriteBackProposals(doc, sheet.id, currentSlide, {
      action: "all",
      ...(extraCitations?.length ? { candidateCitations: extraCitations } : {}),
      locale,
    });
    const selected: Record<string, boolean> = {};
    for (const p of proposals) selected[p.id] = true;
    writeBackOpenerRef.current =
      typeof document !== "undefined" && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setWriteBackProposals(proposals);
    writeBackTargetRef.current = currentTarget;
    setWriteBackSelected(selected);
    setWriteBackNotice(null);
    setWriteBackOpen(true);
  };

  const showWriteBackCount = (count: number) => {
    setWriteBackNotice(t.pitch.syncMindmapApplied(count));
    setTimeout(() => {
      if (mountedRef.current) setWriteBackNotice(null);
    }, 3500);
  };

  const applyMeeting = (chosen: MeetingRecord[]) => {
    if (readOnlyRef.current || !mountedRef.current || deckStreamingRef.current || pendingSlideProposalRef.current || sourceEditorSessionRef.current) {
      return t.pitch.sourceEditor.readOnly;
    }
    if (sourceBlocked || !isSourceScopeCurrent()) return t.sourceTask.restore;
    if (!meetingReview || meetingReview !== readLiveDocument() || meetingReview !== adapter.getDocument()) return t.rejections.STALE_PITCH_EDIT;
    const prepared = prepareMeeting(meetingReview, chosen, locale, t.pitch);
    if ("error" in prepared) return prepared.error;
    const rejection = dispatch(prepared.command);
    if (rejection) return t.rejections[rejection.code];
    if (meetingReview === adapter.getDocument()) return t.rejections.STALE_PITCH_EDIT;
    const saved = new Set(chosen.map(item => item.id));
    setMeetingRecords(previous => previous.filter(item => !saved.has(item.id)));
    setMeetingReview(null);
    showWriteBackCount(chosen.length);
  };

  const handleApplyWriteBack = () => {
    if (!isSourceScopeCurrent()) { dismissWriteBack(true); setWriteBackNotice(t.sourceTask.restore); return; }
    if (pendingSlideProposalRef.current || sourceEditorSessionRef.current) return;
    if (readOnly || deckStreaming) return;
    const target = writeBackTargetRef.current;
    if (!canEditTarget(target) || target.document !== storeApi.getState().doc) { rejectStaleEdit(); return; }
    const chosen = writeBackProposals.filter((p) => writeBackSelected[p.id]);
    if (chosen.length === 0) {
      dismissWriteBack(true);
      return;
    }
    const report = applyAiCommandsDetailed(
      adapter,
      sheet.id,
      chosen.map((p) => p.op),
      `pitch-writeback:${currentSlide?.slideId ?? sheet.id}:${Date.now()}`,
      locale,
    );
    dismissWriteBack(true);
    showWriteBackCount(report.appliedCount);
  };

  const handleJump = (topicId: string) => {
    if (!onJumpToTopic) return;
    setPitchMode(false);
    onJumpToTopic(topicId);
  };

  // Keyboard navigation + modal focus trap (Present Mode & Studio Mode)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isImeComposingEvent(e)) return;
      // The nested source editor owns its complete focus and keyboard scope.
      if (sourceEditorSessionRef.current) return;
      // The modal actions popover owns Escape, Tab and navigation while open.
      if (footerActionsOpen || directorOpen || meetingReview) return;
      if (mode === "present" && presentPanel) {
        if (presentPanel === "map" && e.key.toLowerCase() === "m" && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          setPresentPanel(null);
        }
        return;
      }

      // Radix owns the modal overview's Tab/Escape handling. Do not let the
      // parent presentation consume navigation keys while that dialog is open.
      if (mode === "present" && overviewGridOpen) {
        if ((e.key === "g" || e.key === "G") && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          closeOverview();
        }
        return;
      }

      // Keep Tab focus trapped inside the fullscreen Pitch dialog
      if (e.key === "Tab" && rootRef.current) {
        const focusables = getFocusableElements(rootRef.current);
        if (focusables.length > 0) {
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          const active = document.activeElement as HTMLElement | null;
          if (!active || active === rootRef.current || !rootRef.current.contains(active)) {
            e.preventDefault();
            (e.shiftKey ? last : first).focus();
            return;
          }
          if (e.shiftKey && active === first) {
            e.preventDefault();
            last.focus();
            return;
          }
          if (!e.shiftKey && active === last) {
            e.preventDefault();
            first.focus();
            return;
          }
        }
        return;
      }

      const tag = (e.target as HTMLElement | null)?.tagName;
      const isEditingField =
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        (e.target as HTMLElement | null)?.isContentEditable;

      if (e.key === "Escape") {
        if (presentBlackout) {
          setPresentBlackout(false);
          return;
        }
        if (overviewGridOpen) {
          closeOverview();
          return;
        }
        if (exportWarning) {
          setExportWarning(null);
          return;
        }
        if (gapResearch || writeBackOpen || pendingSlideProposal || activeImagePicker) {
          e.preventDefault();
          const hadImagePicker = Boolean(activeImagePicker);
          const hadGapResearch = Boolean(gapResearch);
          const hadWriteBack = writeBackOpen;
          const hadProposal = Boolean(pendingSlideProposal);
          dismissGapResearch(hadGapResearch && !hadWriteBack);
          dismissImagePicker(hadImagePicker);
          if (hadWriteBack) dismissWriteBack(true);
          setPendingSlideProposal(null);
          if (hadProposal) requestAnimationFrame(() => aiRefineTriggerRef.current?.focus({ preventScroll: true }));
          return;
        }
        if (themeMenuOpen || archetypeMenuOpen || aiMenuOpen || addMenuOpen) {
          setThemeMenuOpen(false);
          setArchetypeMenuOpen(false);
          setAiMenuOpen(false);
          setAddMenuOpen(false);
          return;
        }
        if (mode === "present") {
          if (presentNotesOpen) {
            closePresentNotes();
            return;
          }
          leavePresentation();
          return;
        }
        if (!isEditingField) {
          setPitchMode(false);
        }
        return;
      }

      if (isEditingField || mode === "setup") return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (overviewGridOpen) {
        if (e.key === "g" || e.key === "G") {
          e.preventDefault();
          closeOverview();
        }
        return;
      }
      if ((e.target as HTMLElement | null)?.closest("[data-pitch-drag-handle]")) return;
      // Space activates the focused control; it advances slides only from the
      // presentation surface, never while a button or link owns keyboard focus.
      if (e.key === " " && (e.target as HTMLElement | null)?.closest("button, a[href], [role='button']")) return;

      const navLength = mode === "present" ? presentableSlides.length : slides.length;
      const navigate = mode === "present" ? setPresentIdx : setSlideIdx;
      // Reading a full proposal uses native scrolling, not slide navigation.
      if (pendingSlideProposal && proposalView === "script" && ["ArrowRight", "ArrowLeft", "PageUp", "PageDown", "Home", "End", " "].includes(e.key)) return;
      if (e.key === "g" || e.key === "G") {
        e.preventDefault();
        setProposalView("slide");
        setOverviewGridOpen((v) => !v);
      } else if (mode === "present" && e.key.toLowerCase() === "m" && !presentBlackout) {
        e.preventDefault();
        setPresentPanel("map");
      } else if (mode === "present" && (e.key === "b" || e.key === "B")) {
        e.preventDefault();
        setPresentBlackout((v) => !v);
      } else if (e.key === "n" || e.key === "N") {
        if (mode === "present") {
          if (presenter) presenter.focus();
          else if (presentNotesOpen) closePresentNotes();
          else setPresentNotesOpen(true);
        }
        else {
          setProposalView("slide");
          setDrawerTab("notes");
          setDrawerOpen((v) => pendingSlideProposal && proposalView === "script" ? true : !v);
        }
      } else if (e.key === "ArrowRight" || e.key === "PageDown" || (mode === "present" && e.key === " ")) {
        e.preventDefault();
        setPresentBlackout(false);
        if (mode === "present") stepPresentation(1);
        else navigate(index => Math.min(Math.max(0, navLength - 1), index + 1));
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault();
        setPresentBlackout(false);
        if (mode === "present") stepPresentation(-1);
        else navigate(index => Math.max(0, index - 1));
      } else if (e.key === "Home") {
        e.preventDefault();
        navigate(0);
      } else if (e.key === "End") {
        e.preventDefault();
        navigate(Math.max(0, navLength - 1));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    mode,
    slides.length,
    presentableSlides.length,
    directorOpen,
    meetingReview,
    presenter,
    stepPresentation,
    setPresentIdx,
    setPitchMode,
    themeMenuOpen,
    archetypeMenuOpen,
    aiMenuOpen,
    addMenuOpen,
    footerActionsOpen,
    overviewGridOpen,
    presentPanel,
    closeOverview,
    presentNotesOpen,
    closePresentNotes,
    presentBlackout,
    gapResearch,
    activeImagePicker,
    writeBackOpen,
    pendingSlideProposal,
    proposalView,
    exportWarning,
    dismissGapResearch,
    dismissImagePicker,
    dismissWriteBack,
    leavePresentation,
  ]);

  const progressPct =
    mode === "present"
      ? ((safePresentIdx + 1) / Math.max(1, presentableSlides.length)) * 100
      : ((safeSlideIdx + 1) / Math.max(1, slides.length)) * 100;
  const safeFileBase = sheet.title.replace(/[\\/:*?"<>|]/g, "_") || "mindmap";
  const compatibleArchetypes = currentSlide
    ? getCompatibleArchetypes(currentSlide.archetype, currentSlide)
    : [];
  const variantOptions = currentSlide ? ARCHETYPE_VARIANT_OPTIONS[currentSlide.archetype] ?? [] : [];

  const shellBg = isDark ? "bg-[#090b10] text-slate-100" : "bg-[#f4f5f8] text-slate-900";
  const barBg = isDark
    ? "border-white/10 bg-[#10131c]/95 text-slate-100"
    : "border-slate-200/90 bg-white/95 text-slate-800";

  const effectiveAssetProxyUrlBuilder =
    assetProxyUrlBuilder ??
    (typeof window !== "undefined" && /^https?:$/i.test(window.location.protocol)
      ? (externalUrl: string) => `/api/assets/proxy?url=${encodeURIComponent(externalUrl)}`
      : undefined);

  const executePptxExport = () =>
    void runExport(async () => {
      setExportDeliveryNotice(null);
      const exportDeck: PitchDeckV2 = {
        ...resolvedDeck,
        theme: {
          ...resolvedDeck.theme,
          themeId: activeTheme.id,
          ...(effectiveBrandAccent ? { brandAccent: effectiveBrandAccent } : {}),
        },
      };
      if (!effectiveBrandAccent) delete exportDeck.theme.brandAccent;
      const { exportPitchV2ToPptx } = await import("./pptx-export.js");
      await exportPitchV2ToPptx(doc, exportDeck, `${safeFileBase}.pptx`, {
        sheetId: sheet.id,
        locale,
        appearance,
        themeId: activeTheme.id,
        proxyUrlBuilder: effectiveAssetProxyUrlBuilder,
        onDeliveryReport: (report) => {
          if (!mountedRef.current) return;
          if (report.failedImages.length > 0) {
            setExportDeliveryNotice(
              isChineseLocale(locale)
                ? `PPTX 已导出，但有 ${report.failedImages.length}/${report.totalImages} 张外链图片无法下载内联（已保留占位说明并在演讲备注写入图源链接）。`
                : `PPTX exported, but ${report.failedImages.length}/${report.totalImages} external image(s) could not be embedded (placeholders inserted and source URLs saved in speaker notes).`,
            );
          }
        },
      });
    });

  const handleRequestPptxExport = () => {
    if (presentableSlides.length === 0 || deckStreaming) return;
    const readiness = inspectPitchExportReadiness(resolvedDeck, sheet, doc.assets);
    if (readiness.hasWarnings) {
      setExportWarning(readiness);
      return;
    }
    executePptxExport();
  };

  const presentSlide = useMemo(() => {
    if (mode !== "present" || !activePresentSlide) return activePresentSlide;
    const guarded = guardStalePitchSlidesForDelivery(
      { ...resolvedDeck, slides: [activePresentSlide] },
      sheet,
    );
    return guarded.slides[0] ?? activePresentSlide;
  }, [mode, activePresentSlide, resolvedDeck, sheet]);

  const studioSlide = pendingSlideProposal && safeSlideIdx === pendingSlideProposal.target.slideIndex
    ? diffViewMode === "after" ? pendingSlideProposal.after : pendingSlideProposal.before
    : currentSlide;
  const studioNotes = useMemo(() => mode !== "present" && drawerOpen && drawerTab === "notes" && studioSlide
    ? computeSlideLayout(studioSlide, activeTheme).normalizedSlide.speakerNotes : undefined,
    [mode, drawerOpen, drawerTab, studioSlide, activeTheme]);
  const presentNotes = useMemo(() => mode === "present" && presentNotesOpen && presentSlide
    ? computeSlideLayout(presentSlide, activeTheme).normalizedSlide.speakerNotes : undefined,
    [mode, presentNotesOpen, presentSlide, activeTheme]);
  const studioChartData = useMemo(() => mode !== "present" && drawerOpen && drawerTab === "notes" && studioSlide
    ? getSlideChartData(studioSlide, locale) : [], [mode, drawerOpen, drawerTab, studioSlide, locale]);
  const presentChartData = useMemo(() => mode === "present" && presentNotesOpen && presentSlide
    ? getSlideChartData(presentSlide, locale) : [], [mode, presentNotesOpen, presentSlide, locale]);

  // Keep the opened raw snapshot stable, but report background changes while reading it.
  const sourceViewCurrent = useMemo(() => {
    if (sourceEditorSession?.initialMode !== "view") return true;
    return isPitchSlideViewCurrent(sourceEditorSession.target, doc, sheet.id, resolvedDeck);
  }, [sourceEditorSession, doc, sheet.id, resolvedDeck]);
  const sourceViewNotice = sourceEditorSession?.initialMode === "view"
    ? !sourceViewCurrent ? t.pitch.sourceEditor.viewStaleNotice
      : staleness[sourceEditorSession.target.slideIndex] && staleness[sourceEditorSession.target.slideIndex] !== "fresh" ? t.pitch.staleBannerText : undefined
    : undefined;
  const sourceEditorPanel = sourceEditorSession && <React.Suspense fallback={
    <Dialog.Root open onOpenChange={open => { if (!open) setSourceEditorSession(null); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[100] bg-black/50" />
        <Dialog.Content aria-modal="true" data-editor-theme={mode === "present" || isDark ? "dark" : "light"}
          className={`lm-editor-theme fixed right-0 top-0 z-[101] flex h-dvh w-full max-w-2xl flex-col gap-4 p-6 ${mode === "present" || isDark ? "bg-slate-950 text-white" : "bg-white text-slate-900"}`}
          onCloseAutoFocus={event => {
            event.preventDefault();
            const destination = sourceEditorSession.returnFocusTo?.isConnected ? sourceEditorSession.returnFocusTo
              : mode === "present" ? presentContentTriggerRef.current : fullContentTriggerRef.current;
            destination?.focus({ preventScroll: true });
          }}>
          <Dialog.Title>{sourceEditorSession.initialMode === "view" ? t.pitch.sourceEditor.viewOpen : t.pitch.sourceEditor.open}</Dialog.Title>
          <Dialog.Description>{sourceEditorSession.initialMode === "view" ? t.pitch.sourceEditor.viewDescription : t.pitch.sourceEditor.description}</Dialog.Description>
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
          <Dialog.Close asChild><button type="button" className="min-h-11 self-start rounded-lg border px-3 py-2">{t.pitch.closePanel}</button></Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  }>
    <PitchSourceEditor target={sourceEditorSession.target} initialMode={sourceEditorSession.initialMode}
      initialSection={sourceEditorSession.initialSection} readLiveDocument={readLiveDocument}
      returnFocusTo={sourceEditorSession.returnFocusTo}
      fallbackFocusTo={mode === "present" ? presentContentTriggerRef.current : fullContentTriggerRef.current}
      disabledReason={(readOnly && sourceEditorSession.initialMode === "edit") || deckStreaming || slideOpLoading ? t.pitch.sourceEditor.readOnly
        : pendingSlideProposal ? t.pitch.scriptPreview.editLocked : undefined}
      viewNotice={sourceViewNotice}
      isDark={mode === "present" || isDark} onClose={() => setSourceEditorSession(null)}
      onCommit={(patch, target, verificationNotice) => sourceEditorSession.initialMode === "view"
        ? { ok: false, message: t.pitch.sourceEditor.readOnly }
        : handlePatchCurrentSlide(patch, { target, sourceEditor: true, verificationNotice })
          ? { ok: true } : { ok: false, message: lastSaveErrorRef.current ?? t.pitch.sourceEditor.saveRejected }} />
  </React.Suspense>;

  const hasFooterSecondaryActions = Boolean((onJumpToTopic && currentSlide?.sourceTopicIds[0]) || (hasAi && currentSlide));
  const renderFooterSecondaryActions = (inPopover: boolean) => <>
    {onJumpToTopic && currentSlide && currentSlide.sourceTopicIds[0] && (
      <button type="button" data-pitch-action="jump-topic"
        onClick={() => { setFooterActionsOpen(false); handleJump(currentSlide.sourceTopicIds[0]); }}
        className={`inline-flex min-h-11 min-w-11 items-center gap-2 border border-current/15 px-3 py-2 text-xs font-medium hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-indigo-500 dark:hover:bg-white/10 ${inPopover ? "w-full rounded-lg text-left" : "rounded-full"}`}>
        <ExternalLink className="h-3.5 w-3.5 shrink-0" />{t.pitch.jumpToTopic}
      </button>
    )}
    {canResearchGap && currentSlide && (
      <button type="button" data-pitch-action="research-gap" disabled={Boolean(pendingSlideProposal)}
        onClick={() => {
          setFooterActionsOpen(false);
          const researchedSlide = currentSlide;
          void handleTriggerGapResearch({
            blockId: currentSlide.blocks[0]?.id ?? currentSlide.slideId,
            gapPrompt: currentSlide.speakerNotes.caveatsAndSources[0] || `${currentSlide.headline} ${currentSlide.subheadline ?? ""}`.trim(),
            targetTopicId: currentSlide.sourceTopicIds[0],
            applyToSlide: (result) => {
              const verified = result.epistemic === "source" && result.citations.length > 0;
              const prefix = verified ? "" : isChineseLocale(locale) ? "[综合推理] " : "[Synthesis] ";
              const withCandidate = [
                ...researchedSlide.speakerNotes.caveatsAndSources,
                `${prefix}${result.candidateText}`.slice(0, 280),
              ].slice(0, 10);
              const updatedCaveats = mergeGapResearchSpeakerCaveats(withCandidate, result, isChineseLocale(locale));
              return handlePatchCurrentSlide({
                speakerNotes: { ...researchedSlide.speakerNotes, caveatsAndSources: updatedCaveats },
              }, { target: currentTarget });
            },
          });
        }}
        className={`inline-flex min-h-11 min-w-11 items-center gap-2 border border-indigo-400/35 px-3 py-2 text-xs font-medium text-indigo-500 hover:bg-indigo-500/10 focus-visible:outline-2 focus-visible:outline-indigo-500 disabled:opacity-45 ${inPopover ? "w-full rounded-lg text-left" : "rounded-full"}`}>
        <Globe className="h-3.5 w-3.5 shrink-0" />{t.pitch.researchGapBtn}
      </button>
    )}
  </>;

  // --------------------------------------------------------------------------
  // PRESENT MODE: Ultra-clean fullscreen 16:9 playback with Presenter Console,
  // Slide Overview Grid (G), Elapsed Timer, and Blackout Curtain (B)
  // --------------------------------------------------------------------------
  if (mode === "present" && presentSlide) {
    const navigatePrivately = (go: () => void) => {
      setPresentPanel(null);
      setOverviewGridOpen(false);
      setPresentBlackout(false);
      go();
    };
    return (
      <div
        ref={rootRef}
        data-editor-theme="dark"
        data-pitch-mode="present"
        role="dialog"
        aria-modal="true"
        aria-label={t.toolbar.pitchTitle}
        tabIndex={-1}
        className="lm-editor-theme fixed inset-0 z-80 flex flex-col overflow-hidden bg-[#05060a] text-white outline-none"
      >
        <div className="h-1 w-full bg-white/10">
          <div
            className="h-full bg-indigo-400 transition-all duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>
        {aiError && <p role="alert" className="shrink-0 bg-red-500/15 px-4 py-2 text-sm text-red-200">{aiError}</p>}

        {popupBlocked && <p role="alert" className="bg-amber-400/15 p-2 text-center text-sm text-amber-200">{t.pitch.copilotBlocked}</p>}
        {!presenter && (teaching || route?.shortenedAt !== undefined) && <div className="flex shrink-0 items-center justify-center gap-3 px-3 py-1 text-xs text-indigo-200">
          {teaching && moreSteps && <>
            <span>{revealed === 0 ? t.pitch.teachQuestion : t.pitch.routeTeach}</span>
            <button type="button" data-pitch-action="reveal" onClick={() => stepPresentation(1)} className="min-h-10 shrink-0 rounded-full bg-indigo-400/20 px-3 hover:bg-indigo-400/35">
              {t.pitch.routeReveal} · {revealed}/{revealSteps}
            </button>
          </>}
          {route?.shortenedAt !== undefined && <span role="status" data-pitch-shortened="">{t.pitch.twoMinutes} · {Math.max(0, presentableSlides.length - safePresentIdx - 1)}
            {presentableSlides.slice(safePresentIdx + 1).reduce((total, slide) => total + slideSeconds(slide), 0) > 120 && " · " + t.pitch.routeOverBudget}
          </span>}
        </div>}
        {followMap && <button type="button" data-pitch-path="" onClick={() => setPresentPanel("map")}
          className="mx-auto flex min-h-9 max-w-full shrink-0 items-center gap-2 rounded-full px-4 text-xs text-indigo-200 hover:bg-white/10">
          <Network className="size-4 shrink-0" /><span className="truncate">{currentBranch?.title}</span>
          <ChevronRight className="size-3 shrink-0" /><span className="truncate text-slate-400">{t.pitch.archetypeNames[presentSlide.archetype]}</span>
        </button>}
        <div className="relative flex min-h-0 flex-1 items-center justify-center p-2 sm:p-4">
          <div className="flex h-full min-h-0 w-full min-w-0 flex-1 items-center justify-center">
            <TeachingContext.Provider value={teaching ? revealed : undefined}>
              <InspectClaimContext.Provider value={(trigger, claim) => {
                diveTrigger.current = trigger;
                setPresentPanel({ claim: findClaimKey(presentSlide, claim) });
              }}>
                <SlideStage
                  doc={doc}
                  sheetId={sheet.id}
                  slide={presentSlide}
                  theme={activeTheme}
                  slideIndex={safePresentIdx}
                  sourceSlideIndex={presentableEntries[safePresentIdx]?.sourceIndex}
                  totalSlides={presentableSlides.length}
                  locale={locale}
                  mode="present"
                  readOnly
                />
              </InspectClaimContext.Provider>
            </TeachingContext.Provider>
          </div>

          {/* Presenter Console Side Panel (Next Slide Preview + Timer + Speaker Script) */}
          {presentNotesOpen && (
            <aside id={desktopNotesId} role="region" aria-label={t.pitch.speakerNotesTitle} className="ml-3 hidden h-full w-80 shrink-0 flex-col overflow-hidden rounded-2xl border border-white/12 bg-[#101420]/95 text-xs text-slate-100 shadow-2xl backdrop-blur-xl lg:flex [@media(min-width:640px)_and_(max-height:500px)]:flex [@media(min-width:640px)_and_(max-height:500px)]:w-72">
              <div className="border-b border-white/10 px-4 py-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold tracking-tight">{t.pitch.presenterConsole}</span>
                  <button type="button" onClick={closePresentNotes} aria-label={t.pitch.closeNotes} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-indigo-300">
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <PresenterTimerControls timerStore={presentTimerStore} />
              </div>

              <div className="flex-1 space-y-4 overflow-y-auto p-4">
                {/* Up Next Thumbnail Preview */}
                <div>
                  <div className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    {t.pitch.nextSlidePreview}
                  </div>
                  {nextPresentSlide ? (
                    <button
                      type="button"
                      onClick={() => setPresentIdx(safePresentIdx + 1)}
                      aria-label={t.pitch.goToSlide(safePresentIdx + 2, nextPresentSlide.headline)}
                      className="block w-full overflow-hidden rounded-lg border border-white/15 bg-black/40 p-1.5 text-left transition hover:border-indigo-400/60 focus-visible:outline-2 focus-visible:outline-indigo-300"
                    >
                      <SlideThumbnail
                        doc={doc}
                        sheetId={sheet.id}
                        slide={nextPresentSlide}
                        theme={activeTheme}
                        slideIndex={safePresentIdx + 1}
                        totalSlides={presentableSlides.length}
                        locale={locale}
                        eager
                      />
                      <div className="mt-1.5 truncate text-[11px] font-semibold text-slate-200">
                        {String(safePresentIdx + 2).padStart(2, "0")} · {nextPresentSlide.headline}
                      </div>
                    </button>
                  ) : (
                    <div className="rounded-lg border border-dashed border-white/15 px-3 py-4 text-center text-[11px] text-slate-400">
                      {t.pitch.endOfDeck}
                    </div>
                  )}
                </div>

                {/* Current Slide Speaker Script */}
                <div>
                  <div className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    {t.pitch.speakerNotesTitle}
                  </div>
                  <div className="space-y-2.5 leading-relaxed text-slate-200">
                    {directorCue && <p className="text-indigo-200">AI · {directorCue}</p>}
                    {presentNotes!.openingHook && (
                      <p className="rounded-lg bg-indigo-500/15 px-3 py-2 font-medium text-indigo-200">
                        {presentNotes!.openingHook}
                      </p>
                    )}
                    {presentNotes!.talkingPoints.length > 0 ? (
                      <ul className="space-y-1.5">
                        {presentNotes!.talkingPoints.map((pt, i) => (
                          <li key={i} className="flex gap-1.5">
                            <span className="text-indigo-400">•</span>
                            <span>{pt}</span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="opacity-60">{t.pitch.noNotes}</p>
                    )}
                    {presentNotes!.transitionToNext && (
                      <p className="border-t border-white/10 pt-2 text-[11px] text-emerald-300">
                        → {presentNotes!.transitionToNext}
                      </p>
                    )}
                    {presentNotes!.overflowText && (
                      <div className="border-t border-white/10 pt-2 text-[11px] opacity-80 whitespace-pre-wrap">
                        {presentNotes!.overflowText}
                      </div>
                    )}
                    {presentNotes!.caveatsAndSources.length > 0 && (
                      <div className="border-t border-white/10 pt-2 text-[11px] opacity-80">
                        <div className="mb-1 font-semibold">{t.pitch.caveatsLabel}</div>
                        <ul className="space-y-1">{presentNotes!.caveatsAndSources.map((source, index) => <li key={index}>{source}</li>)}</ul>
                      </div>
                    )}
                    <ChartDataNotes sections={presentChartData} locale={locale} />
                  </div>
                </div>
              </div>
            </aside>
          )}
        </div>

        {presentPanel && presentPanel !== "map" && <PresentationPanel title={t.pitch.deepDive} returnTo={diveTrigger} onClose={() => setPresentPanel(null)}>
          <DeepDive sheet={sheet} slide={presentSlide} slides={presentableSlides} initialClaim={presentPanel.claim} />
        </PresentationPanel>}
        {presentPanel === "map" && <PresentationPanel title={t.pitch.livingMap} returnTo={mapTrigger} onClose={() => setPresentPanel(null)}>
          <LivingMap title={resolvedDeck.title} branches={storyBranches} slides={presentableSlides} current={safePresentIdx} currentBranch={currentBranch}
            onChoose={(index, branchId) => { setPresentIdx(index); setMapBranchId(branchId); setPresentPanel(null); }} />
        </PresentationPanel>}

        {/* Blackout Audience Curtain (Key: B) */}
        {presentBlackout && (
          <div
            onClick={() => setPresentBlackout(false)}
            className="fixed inset-0 z-50 flex cursor-pointer items-center justify-center bg-black text-xs text-white/40"
          >
            <span>{t.pitch.blackoutHint}</span>
          </div>
        )}

        {/* Fullscreen Slide Overview Grid (Key: G) */}
        <Dialog.Root open={overviewGridOpen} onOpenChange={setOverviewGridOpen}>
          <Dialog.Portal>
          <Dialog.Content
            id={overviewId}
            aria-modal="true"
            data-editor-theme="dark"
            aria-describedby={undefined}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              overviewSelectedRef.current?.focus();
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              overviewTriggerRef.current?.focus({ preventScroll: true });
            }}
            onEscapeKeyDown={(event) => event.stopPropagation()}
            className="lm-editor-theme fixed inset-0 z-80 flex flex-col bg-[#080a10] p-3 text-white outline-none sm:p-6"
          >
            <div className="mb-3 flex shrink-0 items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-bold">
                <LayoutGrid className="h-4 w-4 text-indigo-400" />
                <Dialog.Title>{t.pitch.overviewGridTitle}</Dialog.Title>
                <span className="font-mono text-xs text-slate-400">
                  ({presentableSlides.length})
                </span>
              </div>
              <button
                type="button"
                onClick={closeOverview}
                aria-label={t.pitch.closeOverview}
                className="min-h-11 min-w-11 rounded-full border border-white/15 px-3 text-xs hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-indigo-300"
              >
                Esc
              </button>
            </div>
            <div className="grid min-h-0 flex-1 auto-rows-min grid-cols-2 gap-3 overflow-y-auto p-1 sm:grid-cols-3 lg:grid-cols-4">
              {presentableSlides.map((sl, idx) => (
                <button
                  key={`present:${idx}`}
                  ref={idx === safePresentIdx ? overviewSelectedRef : undefined}
                  type="button"
                  aria-label={t.pitch.goToSlide(idx + 1, sl.headline)}
                  aria-current={idx === safePresentIdx ? "true" : undefined}
                  onClick={() => {
                    setPresentIdx(idx);
                    closeOverview();
                  }}
                  className={`flex min-w-0 flex-col items-center overflow-hidden rounded-xl border p-2.5 text-left transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-300 ${
                    idx === safePresentIdx
                      ? "border-indigo-400 bg-indigo-500/15 ring-2 ring-indigo-400/50"
                      : "border-white/10 bg-white/[0.04] hover:border-white/30"
                  }`}
                >
                  <SlideThumbnail
                    doc={doc}
                    sheetId={sheet.id}
                    slide={sl}
                    theme={activeTheme}
                    slideIndex={idx}
                    totalSlides={presentableSlides.length}
                    locale={locale}
                    eager={idx === safePresentIdx}
                  />
                  <div className="mt-2 w-full truncate text-[11px] font-semibold">
                    <span className="mr-1.5 font-mono text-indigo-300">{String(idx + 1).padStart(2, "0")}</span>
                    {sl.headline}
                  </div>
                </button>
              ))}
            </div>
          </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>

        {/* Notes and controls share normal flow, including safe-area space. */}
        {presenter ? <PitchCopilot target={presenter} sheet={sheet} slide={presentSlide} slides={presentableSlides}
          current={safePresentIdx} route={route} cue={directorCue} qa={resolvedDeck.qaBrief ?? []} timer={presentTimerStore}
          timerControls={<PresenterTimerControls timerStore={presentTimerStore} />} records={meetingRecords} update={setMeetingRecords}
          back={() => navigatePrivately(() => stepPresentation(-1))} forward={() => navigatePrivately(() => stepPresentation(1))}
          canBack={safePresentIdx > 0 || revealed > 0} canForward={Boolean(nextPresentSlide || moreSteps)}
          jump={index => navigatePrivately(() => setPresentIdx(index))} shorten={shortenPresentation}
          blackout={presentBlackout} toggleBlackout={() => setPresentBlackout(value => !value)} close={closePresenter} finish={leavePresentation} /> :
        <div className="z-40 flex shrink-0 flex-col items-center gap-2 px-2 pt-1 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
          {presentNotesOpen && (
            <section id={notesId} aria-label={t.pitch.speakerNotesTitle} className="w-full max-w-xl rounded-2xl border border-white/15 bg-[#121622] px-3 pb-3 text-xs text-slate-100 shadow-xl lg:hidden [@media(min-width:640px)_and_(max-height:500px)]:hidden">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold">{t.pitch.speakerNotesTitle}</span>
                <button type="button" onClick={closePresentNotes} aria-label={t.pitch.closeNotes} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-indigo-300">
                  <X className="h-4 w-4" />
                </button>
              </div>
              <PresenterTimerControls timerStore={presentTimerStore} />
              <div className="max-h-[25dvh] space-y-2 overflow-y-auto overscroll-contain leading-relaxed opacity-90">
                {directorCue && <p className="text-indigo-200">AI · {directorCue}</p>}
                {presentNotes!.openingHook && (
                  <p className="font-medium text-indigo-300">{presentNotes!.openingHook}</p>
                )}
                {presentNotes!.talkingPoints.length > 0 ? (
                  <ul className="space-y-1">
                    {presentNotes!.talkingPoints.map((pt, i) => (
                      <li key={i}>• {pt}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="opacity-65">{t.pitch.noNotes}</p>
                )}
                {presentNotes!.transitionToNext && (
                  <p className="border-t border-white/10 pt-2 text-emerald-300">→ {presentNotes!.transitionToNext}</p>
                )}
                {presentNotes!.overflowText && (
                  <div className="border-t border-white/10 pt-2 text-[11px] opacity-80 whitespace-pre-wrap">
                    {presentNotes!.overflowText}
                  </div>
                )}
                {presentNotes!.caveatsAndSources.length > 0 && (
                  <div className="border-t border-white/10 pt-2 text-[11px] opacity-80">
                    <div className="mb-1 font-semibold">{t.pitch.caveatsLabel}</div>
                    <ul className="space-y-1">{presentNotes!.caveatsAndSources.map((source, index) => <li key={index}>{source}</li>)}</ul>
                  </div>
                )}
                <ChartDataNotes sections={presentChartData} locale={locale} />
              </div>
            </section>
          )}
          <div className="flex w-full max-w-xl flex-col items-center gap-1 rounded-2xl border border-white/15 bg-black/75 p-1 text-xs text-white shadow-xl sm:w-auto sm:max-w-full sm:flex-row sm:flex-wrap sm:justify-center sm:rounded-full sm:px-2">
            <div className="flex min-w-0 items-center justify-center gap-1">
              <button type="button" disabled={safePresentIdx === 0 && !revealed} aria-label={t.pitch.prevSlide} onClick={() => stepPresentation(-1)} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-indigo-300 disabled:opacity-30">
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="whitespace-nowrap px-1 font-mono font-semibold">{safePresentIdx + 1} / {presentableSlides.length}</span>
              <button type="button" disabled={safePresentIdx >= presentableSlides.length - 1 && !moreSteps} aria-label={t.pitch.nextSlide} onClick={() => stepPresentation(1)} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-indigo-300 disabled:opacity-30">
                <ChevronRight className="h-4 w-4" />
              </button>
              <PresentElapsedBadge timerStore={presentTimerStore} />
              <button ref={overviewTriggerRef} type="button" onClick={toggleOverview} aria-label={`${t.pitch.overviewGridBtn} (G)`} aria-haspopup="dialog" aria-expanded={overviewGridOpen} aria-controls={overviewId} title={`${t.pitch.overviewGridBtn} (G)`} className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-full px-2 hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-indigo-300">
                <LayoutGrid className="h-3.5 w-3.5" /><span className="hidden lg:inline">{t.pitch.overviewGridBtn}</span>
              </button>
              <button ref={notesTriggerRef} type="button" onClick={togglePresentNotes} aria-expanded={presentNotesOpen} aria-controls={`${notesId} ${desktopNotesId}`} aria-label={t.pitch.notesBtn} className={`inline-flex min-h-11 items-center justify-center gap-1 rounded-full px-2 transition focus-visible:outline-2 focus-visible:outline-indigo-300 ${presentNotesOpen ? "bg-indigo-500/35 text-indigo-200" : "hover:bg-white/15"}`}>
                <FileText className="h-3.5 w-3.5" />{t.pitch.notesBtn}
              </button>
            </div>
            <div className="flex min-w-0 flex-wrap items-center justify-center gap-1">
              {route?.shortenedAt === undefined && nextPresentSlide && <button type="button" data-pitch-action="two-minutes" onClick={shortenPresentation}
                aria-label={t.pitch.twoMinutes} title={t.pitch.twoMinutes} className="inline-flex min-h-11 items-center gap-1 rounded-full px-2 font-mono text-amber-200 hover:bg-white/15">
                <Clock className="size-3.5" />2′
              </button>}
              <button type="button" data-pitch-action="copilot" aria-label={t.pitch.copilot} title={t.pitch.copilot}
                onClick={() => { setPresentNotesOpen(false); openPresenter(); }}
                className="inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-full px-2 text-teal-200 hover:bg-white/15">
                <MonitorPlay className="size-4" /><span className="hidden xl:inline">{t.pitch.copilot}</span>
              </button>
              <button ref={mapTrigger} type="button" data-pitch-action="living-map" aria-label={t.pitch.livingMap}
                title={t.pitch.livingMap + " (M)"} aria-haspopup="dialog" onClick={() => setPresentPanel("map")}
                className="inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-full px-2 text-indigo-200 hover:bg-white/15">
                <Network className="size-4" /><span className="hidden xl:inline">{t.pitch.livingMap}</span>
              </button>
              <button type="button" data-pitch-action="deep-dive" aria-label={t.pitch.deepDive} title={t.pitch.deepDive} aria-haspopup="dialog"
                onClick={event => { diveTrigger.current = event.currentTarget; setPresentPanel({}); }}
                className="inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-full px-2 text-indigo-200 hover:bg-white/15">
                <Search className="size-4" /><span className="hidden xl:inline">{t.pitch.deepDive}</span>
              </button>
              <button ref={presentContentTriggerRef} type="button" data-pitch-action="present-full-content"
                aria-haspopup="dialog" disabled={deckStreaming} onClick={event => openPresentSourceReader(event.currentTarget)}
                className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-full px-3 hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-indigo-300 disabled:opacity-45">
                <FileText className="h-3.5 w-3.5 shrink-0" /><span className="max-sm:sr-only">{t.pitch.sourceEditor.viewOpen}</span>
              </button>
              <button type="button" onClick={() => setPresentBlackout((v) => !v)} title={`${t.pitch.blackoutBtn} (B)`} aria-pressed={presentBlackout} className="hidden min-h-11 items-center rounded-full px-2 hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-indigo-300 sm:inline-flex">{t.pitch.blackoutBtn}</button>
              <button type="button" onClick={leavePresentation} className="min-h-11 rounded-full px-3 hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-indigo-300">{t.pitch.backToStudio}</button>
              <button type="button" onClick={() => setPitchMode(false)} aria-label={t.pitch.exitTitle} title={t.pitch.exitTitle} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-indigo-300"><X className="h-4 w-4" /></button>
            </div>
          </div>
        </div>}
        {sourceEditorPanel}
      </div>
    );
  }

  // --------------------------------------------------------------------------
  // SETUP / STORYBOARD MODE & SLIDE STUDIO MODE
  // --------------------------------------------------------------------------
  return (
    <div
      ref={rootRef}
      data-editor-theme={isDark ? "dark" : "light"}
      data-pitch-mode={mode}
      role="dialog"
      aria-modal="true"
      aria-label={t.toolbar.pitchTitle}
      tabIndex={-1}
      className={`lm-editor-theme fixed inset-0 z-80 flex flex-col overflow-hidden outline-none ${shellBg}`}
    >
      {/* Top Studio Bar */}
      <div className={`flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-3 py-2 text-xs sm:px-5 ${barBg}`}>
        {/* Left: Title + 3-mode Switcher */}
        <div className="flex items-center gap-2.5">
          {mode === "studio" && (
            <button
              type="button"
              onClick={() => setRailOpen((v) => !v)}
              aria-label={t.pitch.toggleRail}
              title={t.pitch.toggleRail}
              className="rounded-lg p-1.5 opacity-75 hover:bg-black/5 hover:opacity-100 dark:hover:bg-white/10"
            >
              {railOpen ? <PanelLeftClose className="h-4 w-4" /> : <PanelLeftOpen className="h-4 w-4" />}
            </button>
          )}
          <span className="font-bold tracking-tight">{t.pitch.studioTitle}</span>
          <div className={`${pendingSlideProposal ? "hidden sm:flex" : "flex"} items-center rounded-full border p-0.5 ${isDark ? "border-white/10 bg-white/5" : "border-slate-200 bg-slate-100"}`}>
            <button
              type="button"
              onClick={enterSetup}
              className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                mode === "setup"
                  ? "bg-indigo-600 text-white shadow-2xs"
                  : "opacity-75 hover:opacity-100"
              }`}
            >
              {t.pitch.modeSetup}
            </button>
            <button
              type="button"
              onClick={() => setMode("studio")}
              className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                mode === "studio"
                  ? "bg-indigo-600 text-white shadow-2xs"
                  : "opacity-75 hover:opacity-100"
              }`}
            >
              {t.pitch.modeStudio}
            </button>
          </div>
          {mode === "studio" && (
            <span
              title={rhythmScore.notes.join("; ") || t.pitch.rhythmLabel(rhythmScore.score)}
              className={`hidden md:inline-flex items-center rounded-full border px-2 py-0.5 font-mono text-[10.5px] font-semibold ${
                rhythmScore.score >= 80
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300"
                  : "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-300"
              }`}
            >
              {t.pitch.rhythmLabel(rhythmScore.score)}
            </span>
          )}
          {byteUsage.nearLimit && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[10.5px] font-semibold text-amber-600 dark:text-amber-300">
              <AlertCircle className="h-3 w-3" />
              {t.pitch.budgetWarning(Math.round(byteUsage.ratio * 100))}
            </span>
          )}
          {deckStreaming && (
            <div className="inline-flex items-center gap-1.5">
              <span className="inline-flex items-center gap-1 rounded-full bg-indigo-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-500">
                <Loader2 className="h-3 w-3 animate-spin" />
                {t.pitch.generatingDeck(streamProgress.done, streamProgress.total)}
              </span>
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="inline-flex items-center gap-1 rounded-full border border-red-400/50 px-2.5 py-0.5 text-[11px] font-semibold text-red-500 hover:bg-red-500/10"
              >
                <Square className="h-2.5 w-2.5" />
                {t.pitch.stopGenerating}
              </button>
            </div>
          )}
        </div>

        {/* Center/Right Studio Tools */}
        <div ref={menusRef} className={`${pendingSlideProposal ? "hidden sm:flex" : "flex"} flex-wrap items-center gap-1.5`}>
          {mode === "studio" && currentSlide && (
            <>
              <button
                ref={fullContentTriggerRef}
                type="button"
                data-pitch-action="full-content"
                aria-haspopup="dialog"
                disabled={deckStreaming || slideOpLoading || Boolean(pendingSlideProposal) || Boolean(gapResearch?.loading) || imageUploadBusy}
                onClick={event => openSourceEditor("slide", event.currentTarget)}
                className="inline-flex min-h-11 min-w-11 items-center gap-1.5 rounded-full border border-current/15 px-3 py-1.5 text-xs font-semibold hover:bg-black/5 disabled:opacity-50 dark:hover:bg-white/10"
              >
                <FileText className="h-3.5 w-3.5" />
                {readOnly ? t.pitch.sourceEditor.viewOpen : t.pitch.sourceEditor.open}
              </button>
              {/* Theme Switcher */}
              <div className="relative">
                <button
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={themeMenuOpen}
                  aria-label={t.pitch.themeLabel}
                  disabled={Boolean(pendingSlideProposal)}
                  onClick={() => {
                    setThemeMenuOpen((v) => !v);
                    setArchetypeMenuOpen(false);
                    setAiMenuOpen(false);
                  }}
                  className="inline-flex items-center gap-1 rounded-full border border-current/15 px-2.5 py-1 hover:bg-black/5 dark:hover:bg-white/10"
                >
                  <Palette className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">
                    {isChineseLocale(locale) ? activeTheme.nameZh : activeTheme.name}
                  </span>
                </button>
                {themeMenuOpen && (
                  <div
                    role="menu"
                    aria-label={t.pitch.themeLabel}
                    className={`absolute right-0 top-9 z-50 w-64 rounded-xl border p-2 shadow-xl ${
                      isDark ? "border-white/15 bg-[#151a26] text-white" : "border-slate-200 bg-white text-slate-900"
                    }`}
                  >
                    <div className="space-y-0.5">
                      {PITCH_THEME_LIST.map((th) => (
                        <button
                          key={th.id}
                          type="button"
                          role="menuitem"
                          onClick={() => handleSelectTheme(th.id)}
                          className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                            activeTheme.id === th.id
                              ? "bg-indigo-500/15 font-bold text-indigo-500"
                              : "hover:bg-black/5 dark:hover:bg-white/10"
                          }`}
                        >
                          <span
                            className="h-4 w-4 shrink-0 rounded-full border border-black/15"
                            style={{
                              background: `linear-gradient(135deg, ${th.bgCanvas.slice(0, 7)} 50%, ${th.accentPrimary.slice(0, 7)} 50%)`,
                            }}
                          />
                          <div className="min-w-0 truncate">
                            {isChineseLocale(locale) ? th.nameZh : th.name}
                          </div>
                        </button>
                      ))}
                    </div>

                    {!readOnly && (
                      <div className="mt-2 border-t border-current/10 pt-2">
                        <div className="mb-1.5 flex items-center justify-between text-[10.5px] font-semibold opacity-75">
                          <span>{t.pitch.brandAccentLabel}</span>
                          {effectiveBrandAccent && (
                            <button
                              type="button"
                              onClick={() => handleSelectBrandAccent(undefined)}
                              className="text-indigo-500 hover:underline"
                            >
                              {t.pitch.brandAccentReset}
                            </button>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {BRAND_ACCENT_PRESETS.map((hex) => (
                            <button
                              key={hex}
                              type="button"
                              aria-label={hex}
                              onClick={() => handleSelectBrandAccent(hex)}
                              className={`h-5 w-5 rounded-full border transition ${
                                effectiveBrandAccent?.toUpperCase().startsWith(hex)
                                  ? "scale-110 ring-2 ring-indigo-400"
                                  : "border-black/20 hover:scale-105"
                              }`}
                              style={{ backgroundColor: hex }}
                            />
                          ))}
                          <input
                            type="color"
                            aria-label={t.pitch.brandAccentLabel}
                            value={(effectiveBrandAccent ?? activeTheme.accentPrimary).slice(0, 7)}
                            onChange={(e) => handleSelectBrandAccent(e.target.value, { debounce: true })}
                            className="h-5 w-6 cursor-pointer rounded border-0 bg-transparent p-0"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Compatible Archetype & Variant Switcher */}
              {!readOnly && (compatibleArchetypes.length > 1 || variantOptions.length > 1) && (
                <div className="relative">
                  <button
                    type="button"
                    aria-haspopup="menu"
                    aria-expanded={archetypeMenuOpen}
                    aria-label={t.pitch.archetypeLabel}
                    disabled={Boolean(pendingSlideProposal)}
                    onClick={() => {
                      setArchetypeMenuOpen((v) => !v);
                      setThemeMenuOpen(false);
                      setAiMenuOpen(false);
                    }}
                    className="inline-flex items-center gap-1 rounded-full border border-current/15 px-2.5 py-1 hover:bg-black/5 dark:hover:bg-white/10"
                  >
                    <LayoutTemplate className="h-3.5 w-3.5" />
                    <span className="hidden md:inline">
                      {t.pitch.archetypeNames[currentSlide.archetype] ?? currentSlide.archetype}
                    </span>
                  </button>
                  {archetypeMenuOpen && (
                    <div
                      role="menu"
                      aria-label={t.pitch.archetypeLabel}
                      className={`absolute right-0 top-9 z-50 w-56 rounded-xl border p-1.5 shadow-xl ${
                        isDark ? "border-white/15 bg-[#151a26] text-white" : "border-slate-200 bg-white text-slate-900"
                      }`}
                    >
                      {compatibleArchetypes.map((arch) => (
                        <button
                          key={arch}
                          type="button"
                          role="menuitem"
                          onClick={() => handleSwitchArchetype(arch)}
                          className={`block w-full rounded-lg px-2.5 py-1.5 text-left text-xs ${
                            currentSlide.archetype === arch
                              ? "bg-indigo-500/15 font-bold text-indigo-500"
                              : "hover:bg-black/5 dark:hover:bg-white/10"
                          }`}
                        >
                          {t.pitch.archetypeNames[arch] ?? arch}
                        </button>
                      ))}
                      {variantOptions.length > 1 && (
                        <div className="mt-1.5 border-t border-current/10 pt-1.5">
                          <div className="px-2.5 pb-1 text-[10px] font-bold uppercase tracking-wider opacity-60">
                            {t.pitch.variantHeading}
                          </div>
                          {variantOptions.map((v) => (
                            <button
                              key={v.id}
                              type="button"
                              role="menuitem"
                              onClick={() => handleSwitchVariant(v.id)}
                              className={`block w-full rounded-lg px-2.5 py-1 text-left text-[11.5px] ${
                                currentSlide.variant === v.id
                                  ? "bg-indigo-500/15 font-bold text-indigo-500"
                                  : "hover:bg-black/5 dark:hover:bg-white/10"
                              }`}
                            >
                              {isChineseLocale(locale) ? v.labelZh : v.labelEn}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Overview Slide Sorter Grid Toggle */}
              <button
                ref={overviewTriggerRef}
                type="button"
                onClick={toggleOverview}
                aria-label={`${t.pitch.overviewGridBtn} (G)`}
                aria-expanded={overviewGridOpen}
                aria-controls={overviewId}
                title={`${t.pitch.overviewGridBtn} (G)`}
                className={`inline-flex min-h-9 min-w-9 items-center justify-center gap-1 rounded-full border px-2.5 py-1 transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500 ${
                  overviewGridOpen
                    ? "border-indigo-500/50 bg-indigo-500/15 text-indigo-500"
                    : "border-current/15 hover:bg-black/5 dark:hover:bg-white/10"
                }`}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
                <span className="hidden xl:inline">{t.pitch.overviewGridBtn}</span>
              </button>

              {/* Toggle Source Badges */}
              <button
                type="button"
                onClick={() => setShowBadges((v) => !v)}
                aria-label={showBadges ? t.pitch.hideBadges : t.pitch.showBadges}
                aria-pressed={showBadges}
                className={`inline-flex min-h-9 min-w-9 items-center justify-center gap-1 rounded-full border px-2.5 py-1 transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500 ${
                  showBadges
                    ? "border-indigo-500/50 bg-indigo-500/15 text-indigo-500"
                    : "border-current/15 hover:bg-black/5 dark:hover:bg-white/10"
                }`}
              >
                {showBadges ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                <span className="hidden lg:inline">
                  {showBadges ? t.pitch.hideBadges : t.pitch.showBadges}
                </span>
              </button>

              {/* Sync Insights to Mindmap button */}
              {!readOnly && (
                <button
                  type="button"
                  onClick={() => openWriteBackReview()}
                  aria-label={t.pitch.syncMindmapBtn}
                  disabled={Boolean(pendingSlideProposal)}
                  aria-expanded={writeBackOpen}
                  className="inline-flex min-h-9 min-w-9 items-center justify-center gap-1 rounded-full border border-current/15 px-2.5 py-1 hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500 dark:hover:bg-white/10"
                >
                  <GitBranch className="h-3.5 w-3.5" />
                  <span className="hidden xl:inline">{t.pitch.syncMindmapBtn}</span>
                </button>
              )}

              {/* Per-Slide AI Refine Menu */}
              {hasAi && (
                <div className="relative">
                  <button
                    ref={aiRefineTriggerRef}
                    type="button"
                    aria-haspopup="menu"
                    aria-expanded={aiMenuOpen}
                    disabled={slideOpLoading || deckStreaming || Boolean(pendingSlideProposal)}
                    onClick={() => {
                      setAiMenuOpen((v) => !v);
                      setThemeMenuOpen(false);
                      setArchetypeMenuOpen(false);
                    }}
                    className="inline-flex items-center gap-1 rounded-full bg-indigo-600 px-3 py-1 font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                  >
                    {slideOpLoading ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )}
                    <span>{slideOpLoading ? t.pitch.aiRefining : t.pitch.aiRefineBtn}</span>
                  </button>
                  {aiMenuOpen && (
                    <div
                      role="menu"
                      aria-label={t.pitch.aiRefineBtn}
                      className={`absolute right-0 top-9 z-50 w-52 rounded-xl border p-1.5 shadow-xl ${
                        isDark ? "border-white/15 bg-[#151a26] text-white" : "border-slate-200 bg-white text-slate-900"
                      }`}
                    >
                      {AI_SLIDE_OPS.map((op) => {
                        const switchTarget =
                          op === "switch_archetype"
                            ? compatibleArchetypes.find((a) => a !== currentSlide.archetype) ??
                              (currentSlide.archetype === "bento-grid" ? "structured-list" : "bento-grid")
                            : undefined;
                        return (
                          <button
                            key={op}
                            type="button"
                            role="menuitem"
                            onClick={() => void handleRunSlideOp(op, switchTarget)}
                            className="block w-full rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-indigo-500/15"
                          >
                            {t.pitch.slideOps[op] ?? op}
                            {switchTarget ? ` → ${t.pitch.archetypeNames[switchTarget] ?? switchTarget}` : ""}
                          </button>
                        );
                      })}
                      {staleness[safeSlideIdx] && staleness[safeSlideIdx] !== "fresh" && (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => void handleRunSlideOp("refresh_from_mindmap")}
                          className="mt-1 block w-full rounded-lg border-t border-current/10 px-2.5 py-1.5 text-left text-xs font-semibold text-amber-500 hover:bg-amber-500/15"
                        >
                          {t.pitch.slideOps.refresh_from_mindmap}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {/* Export PPTX */}
          <button
            type="button"
            disabled={exportStatus === "exporting" || deckStreaming || presentableSlides.length === 0}
            onClick={handleRequestPptxExport}
            className="inline-flex items-center gap-1 rounded-full border border-current/15 px-3 py-1 font-medium hover:bg-black/5 disabled:cursor-wait disabled:opacity-50 dark:hover:bg-white/10"
          >
            <Download className="h-3.5 w-3.5" />
            {t.pitch.exportPptx}
          </button>

          {mode === "studio" && <button type="button" ref={meetingTrigger} data-pitch-action="meeting" aria-label={t.pitch.meetingMemory}
            title={t.pitch.meetingMemory} aria-haspopup="dialog" disabled={deckStreaming || slideOpLoading || Boolean(pendingSlideProposal) || imageUploadBusy}
            onClick={() => setMeetingReview(doc)}
            className="inline-flex min-h-9 items-center gap-1 rounded-full border border-teal-500/40 px-3 font-semibold text-teal-800 hover:bg-teal-500/10 disabled:opacity-50 dark:text-teal-200">
            <ClipboardCheck className="size-4" /><span className={meetingRecords.length ? "" : "hidden xl:inline"}>{t.pitch.meetingMemory}</span>
            {meetingRecords.length > 0 && <span className="tabular-nums">{meetingRecords.length}</span>}
          </button>}
          <button type="button" ref={directorTrigger} data-pitch-action="director" aria-label={t.pitch.director} title={t.pitch.director} aria-haspopup="dialog"
            disabled={deckStreaming || !presentableSlides.length || Boolean(pendingSlideProposal)} onClick={() => setDirectorOpen(true)}
            className="inline-flex min-h-9 items-center gap-1 rounded-full border border-indigo-400/40 px-3 font-semibold text-indigo-700 hover:bg-indigo-500/15 disabled:opacity-50 dark:text-indigo-200">
            <Clapperboard className="size-4" /><span className="hidden xl:inline">{t.pitch.director}</span>
          </button>
          <button type="button" data-pitch-action="start-map" aria-label={t.pitch.mapStart} title={t.pitch.mapStart}
            onClick={() => { enterPresentation(); setPresentPanel("map"); }} disabled={deckStreaming || presentableSlides.length === 0}
            className="inline-flex items-center gap-1 rounded-full border border-indigo-400/40 bg-indigo-500/10 px-3 py-1 font-semibold text-indigo-700 hover:bg-indigo-500/20 disabled:opacity-50 dark:text-indigo-200">
            <Network className="size-4" /><span className="hidden sm:inline">{t.pitch.mapStart}</span>
          </button>

          {/* Present Button */}
          <button
            type="button"
            onClick={enterPresentation}
            aria-label={t.pitch.modePresent}
            disabled={deckStreaming || presentableSlides.length === 0}
            className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-3 py-1 font-semibold text-white hover:bg-emerald-500"
          >
            <Play className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{t.pitch.modePresent}</span>
          </button>

          {/* Exit */}
          <button
            type="button"
            onClick={() => setPitchMode(false)}
            aria-label={t.pitch.exitTitle}
            title={t.pitch.exitTitle}
            className="rounded-full p-1.5 hover:bg-black/10 dark:hover:bg-white/10"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        {pendingSlideProposal && <button type="button" onClick={() => setPitchMode(false)} aria-label={t.pitch.exitTitle}
          className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full hover:bg-black/10 focus-visible:outline-2 focus-visible:outline-indigo-500 sm:hidden dark:hover:bg-white/10">
          <X className="h-4 w-4" />
        </button>}
      </div>

      {/* Export / AI Status Strip */}
      {exportStatus === "exporting" && (
        <p role="status" className="bg-indigo-500/10 px-5 py-1 text-xs">
          {t.exportModal.exporting}
        </p>
      )}
      {exportStatus === "success" && (
        <p role="status" className="bg-emerald-500/10 px-5 py-1 text-xs text-emerald-600 dark:text-emerald-300">
          {t.exportModal.downloadStarted}
        </p>
      )}
      {exportStatus === "error" && (
        <p role="alert" className="bg-red-500/10 px-5 py-1 text-xs text-red-600 dark:text-red-300">
          {t.exportModal.exportError}
        </p>
      )}
      {exportWarning && (
        <div
          role="alertdialog"
          aria-label={t.pitch.exportReadinessTitle}
          className="flex flex-wrap items-center justify-between gap-3 border-b border-amber-500/35 bg-amber-500/12 px-5 py-2.5 text-xs"
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-1.5 font-semibold text-amber-700 dark:text-amber-300">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span>{t.pitch.exportReadinessTitle}</span>
            </div>
            {exportWarning.placeholderCount > 0 && (
              <p className="opacity-90">
                {t.pitch.exportReadinessPlaceholderItem(
                  exportWarning.placeholderCount,
                  exportWarning.placeholderSlideIds.length,
                )}
              </p>
            )}
            {(exportWarning.staleUpdatedSlideIds.length > 0 ||
              exportWarning.staleDeletedSlideIds.length > 0) && (
              <p className="opacity-90">
                {t.pitch.exportReadinessStaleItem(
                  exportWarning.staleUpdatedSlideIds.length,
                  exportWarning.staleDeletedSlideIds.length,
                )}
              </p>
            )}
            {exportWarning.externalImageCount > 0 && (
              <p className="opacity-90">
                {isChineseLocale(locale)
                  ? `含 ${exportWarning.externalImageCount} 张未内联外链图片（分布于 ${exportWarning.externalImageSlideIds.length} 页），导出时将尝试自动下载内联。`
                  : `${exportWarning.externalImageCount} external image(s) across ${exportWarning.externalImageSlideIds.length} slide(s) will be fetched and embedded on export.`}
              </p>
            )}
            <p className="text-[11px] opacity-75">{t.pitch.exportReadinessNote}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setExportWarning(null)}
              className="rounded-full border border-current/20 px-3 py-1 font-medium hover:bg-black/5 dark:hover:bg-white/10"
            >
              {t.pitch.exportReadinessCancel}
            </button>
            <button
              type="button"
              onClick={() => {
                setExportWarning(null);
                executePptxExport();
              }}
              className="rounded-full bg-amber-600 px-3 py-1 font-semibold text-white hover:bg-amber-500"
            >
              {t.pitch.exportReadinessConfirm}
            </button>
          </div>
        </div>
      )}
      {exportDeliveryNotice && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 border-b border-amber-500/30 bg-amber-500/10 px-5 py-1.5 text-xs text-amber-700 dark:text-amber-300"
        >
          <span>{exportDeliveryNotice}</span>
          <button
            type="button"
            onClick={() => setExportDeliveryNotice(null)}
            aria-label={t.pitch.closePanel}
            className="rounded p-0.5 opacity-70 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {writeBackNotice && (
        <p role="status" className="bg-emerald-500/10 px-5 py-1 text-xs text-emerald-600 dark:text-emerald-300">
          {writeBackNotice}
        </p>
      )}
      {sourceBlocked && <p role="alert" className="bg-amber-500/10 px-5 py-2 text-xs text-amber-700 dark:text-amber-200">{t.sourceTask.restore}</p>}
      {sourceSession && !sourceBlocked && <p className="px-5 py-1 text-xs opacity-70">{t.sourceTask.active} · {sourceSession.task.mode === "sources_only" ? t.sourceTask.only : t.sourceTask.withWeb}</p>}
      {aiError && mode === "studio" && (
        <p role="alert" className="bg-red-500/10 px-5 py-1 text-xs text-red-600 dark:text-red-300">
          {aiError}
        </p>
      )}
      {manualEditNotice && mode === "studio" && (
        <p role="status" className="bg-amber-500/10 px-5 py-1 text-xs text-amber-700 dark:text-amber-200">
          {manualEditNotice}
        </p>
      )}

      {/* Main Content Area */}
      {mode === "setup" && digest && intent ? (
        <div className="min-h-0 flex-1 overflow-hidden">
          <StoryboardPanel
            digest={digest}
            intent={sourceIntent(intent)}
            onIntentChange={setIntent}
            contextBooster={contextBooster}
            onContextBoosterChange={setContextBooster}
            outline={outline}
            onOutlineChange={setOutline}
            gapFills={gapFills}
            onGapFillChange={(idx, val) => setGapFills((prev) => ({ ...prev, [idx]: val }))}
            hasAi={hasAi}
            readOnly={readOnly}
            isDark={isDark}
            outlineLoading={outlineLoading}
            deckStreaming={deckStreaming}
            streamProgress={streamProgress}
            aiError={aiError}
            onSmartCompile={handleSmartCompile}
            onGenerateStoryboard={() => void handleGenerateStoryboard()}
            onGenerateDeck={() => void handleGenerateDeck()}
            onStopGenerating={() => abortRef.current?.abort()}
          />
        </div>
      ) : (
        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          {/* Left Collapsible 16:9 Live Thumbnail Rail (overlay drawer on < md viewports) */}
          {railOpen && (
            <>
              <div
                aria-hidden="true"
                onClick={() => setRailOpen(false)}
                className="absolute inset-0 z-20 bg-black/35 md:hidden"
              />
              <aside
                aria-label={t.pitch.slideThumbnailsAria}
                className={`flex w-56 max-w-[82vw] shrink-0 flex-col border-r max-md:absolute max-md:inset-y-0 max-md:left-0 max-md:z-30 max-md:shadow-2xl ${
                  isDark ? "border-white/10 bg-[#0d1018]" : "border-slate-200 bg-slate-50/95"
                }`}
              >
              <div className="flex items-center justify-between border-b border-current/10 px-3 py-2 text-[11px] font-semibold">
                <span>
                  {safeSlideIdx + 1} / {slides.length}
                </span>
                {!readOnly && (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={handleSmartCompile}
                      aria-label={t.pitch.resetSmart}
                      disabled={Boolean(pendingSlideProposal)}
                      title={t.pitch.resetSmart}
                      className="rounded p-1 opacity-70 hover:bg-black/10 hover:opacity-100 dark:hover:bg-white/10"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                    </button>
                    <div className="relative" data-pitch-add-menu>
                      <button
                        type="button"
                        onClick={() => setAddMenuOpen((v) => !v)}
                        title={t.pitch.addSlide}
                        disabled={Boolean(pendingSlideProposal)}
                        className="inline-flex items-center gap-0.5 rounded-md bg-indigo-600 px-2 py-0.5 text-[10.5px] font-semibold text-white hover:bg-indigo-500"
                      >
                        <Plus className="h-3 w-3" /> {t.pitch.addSlide}
                      </button>
                      {addMenuOpen && (
                        <div
                          role="menu"
                          aria-label={t.pitch.addSlideTemplateHeading}
                          className={`absolute left-0 top-7 z-40 w-44 rounded-xl border p-1.5 shadow-xl ${
                            isDark ? "border-white/15 bg-[#151a26] text-white" : "border-slate-200 bg-white text-slate-900"
                          }`}
                        >
                          <div className="px-2 pb-1 text-[10px] font-bold uppercase tracking-wider opacity-60">
                            {t.pitch.addSlideTemplateHeading}
                          </div>
                          {QUICK_SLIDE_TEMPLATES.map((tpl) => (
                            <button
                              key={tpl.id}
                              type="button"
                              role="menuitem"
                              onClick={() => handleAddSlide(tpl.id)}
                              className="block w-full rounded-lg px-2 py-1.5 text-left text-[11.5px] font-medium hover:bg-indigo-500/15"
                            >
                              {t.pitch.archetypeNames[tpl.archetype] ?? tpl.archetype}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>

              <div className="flex-1 space-y-2 overflow-y-auto overflow-x-hidden p-2.5">
                <DndContext
                  sensors={sensors}
                  accessibility={{ announcements: keyboardDrag.announcements, restoreFocus: false }}
                  collisionDetection={closestCenter}
                  onDragEnd={handleThumbDragEnd}
                  onDragStart={() => { dragDeckRef.current = resolvedDeck; }}
                >
                  <SortableContext
                    items={thumbSortableItems}
                    strategy={verticalListSortingStrategy}
                  >
                    {slides.map((s, idx) => (
                      <SortableThumbItem
                        key={`slide:${idx}`}
                        doc={doc}
                        sheetId={sheet.id}
                        slide={s}
                        theme={activeTheme}
                        index={idx}
                        total={slides.length}
                        selected={idx === safeSlideIdx}
                        staleStatus={staleness[idx] ?? "fresh"}
                        locale={locale}
                        readOnly={thumbsReadOnly}
                        isDark={isDark}
                        staleLabels={thumbStaleLabels}
                        actionLabels={thumbActionLabels}
                        navigateLabel={t.pitch.goToSlide(idx + 1, s.headline)}
                        onSelectSlide={handleSelectSlideThumb}
                        onDuplicateSlide={handleDuplicateSlide}
                        onToggleHiddenSlide={handleToggleSlideHidden}
                        onDeleteSlide={handleDeleteSlide}
                      />
                    ))}
                  </SortableContext>
                </DndContext>
              </div>
              </aside>
            </>
          )}

          {/* Center 16:9 Interactive Stage + Collapsible Bottom Drawer */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {/* Stale-source refresh banner (Phase 2) */}
            {currentSlide &&
              !pendingSlideProposal &&
              staleness[safeSlideIdx] &&
              staleness[safeSlideIdx] !== "fresh" && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-400/30 bg-amber-500/10 px-4 py-1.5 text-xs text-amber-700 dark:text-amber-200">
                  <div className="flex items-center gap-1.5 font-medium">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                    <span>{t.pitch.staleBannerText}</span>
                  </div>
                  {hasAi && !readOnly && (
                    <button
                      type="button"
                      disabled={slideOpLoading}
                      onClick={() => void handleRunSlideOp("refresh_from_mindmap")}
                      className="inline-flex items-center gap-1 rounded-full bg-amber-600 px-3 py-0.5 text-[11px] font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
                    >
                      <RefreshCw className="h-3 w-3" />
                      {t.pitch.staleRefreshBtn}
                    </button>
                  )}
                </div>
              )}

            {/* Non-destructive Per-Slide AI Diff Preview Banner */}
            {pendingSlideProposal && safeSlideIdx === pendingSlideProposal.target.slideIndex && (
              <div className="flex max-h-[45dvh] shrink-0 flex-wrap items-center justify-between gap-2 overflow-y-auto border-b border-indigo-500/30 bg-indigo-500/12 px-4 py-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 font-bold text-indigo-600 dark:text-indigo-300">
                    <Sparkles className="h-3.5 w-3.5" />
                    {t.pitch.diffPreviewHeading}: {t.pitch.slideOps[pendingSlideProposal.op] ?? pendingSlideProposal.op}
                  </span>
                  <div role="group" aria-label={t.pitch.diffPreviewHeading} className="flex flex-wrap gap-1">
                    {(["slide", "script"] as const).map(view => (
                      <button key={view} type="button" data-pitch-proposal-view={view} aria-pressed={proposalView === view}
                        onClick={() => {
                          setProposalView(view);
                          setOverviewGridOpen(false);
                          // The script comparison needs the space occupied by the notes drawer on small screens.
                          if (view === "script") setDrawerOpen(false);
                        }}
                        className={`min-h-11 rounded-lg border px-3 py-2 font-semibold ${proposalView === view ? "border-indigo-600 bg-indigo-600 text-white" : "border-current/20 hover:bg-indigo-500/10"}`}>
                        {view === "slide" ? t.pitch.scriptPreview.slideView : t.pitch.scriptPreview.scriptView}
                      </button>
                    ))}
                  </div>
                  {proposalView === "slide" && <div className={`inline-flex rounded-full border p-0.5 text-[11px] ${isDark ? "border-white/15 bg-black/30" : "border-indigo-200 bg-white"}`}>
                    <button
                      type="button"
                      onClick={() => setDiffViewMode("before")}
                      aria-pressed={diffViewMode === "before"}
                      className={`min-h-11 rounded-full px-2.5 py-0.5 font-semibold ${
                        diffViewMode === "before" ? "bg-slate-600 text-white" : "opacity-70 hover:opacity-100"
                      }`}
                    >
                      {t.pitch.diffViewBefore}
                    </button>
                    <button
                      type="button"
                      onClick={() => setDiffViewMode("after")}
                      aria-pressed={diffViewMode === "after"}
                      className={`min-h-11 rounded-full px-2.5 py-0.5 font-semibold ${
                        diffViewMode === "after" ? "bg-indigo-600 text-white" : "opacity-70 hover:opacity-100"
                      }`}
                    >
                      {t.pitch.diffViewAfter}
                    </button>
                  </div>}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => { setPendingSlideProposal(null); requestAnimationFrame(() => aiRefineTriggerRef.current?.focus({ preventScroll: true })); }}
                    className="min-h-11 rounded-full border border-current/20 px-3 py-1 font-semibold hover:bg-black/5 dark:hover:bg-white/10"
                  >
                    {t.pitch.diffDiscard}
                  </button>
                  <button
                    type="button"
                    onClick={handleAcceptSlideProposal}
                    disabled={Boolean(pendingSlideProposal.saveError) || readOnly || deckStreaming}
                    className="inline-flex min-h-11 items-center gap-1 rounded-full bg-emerald-600 px-3.5 py-1 font-semibold text-white hover:bg-emerald-500 disabled:opacity-45"
                  >
                    <Check className="h-3.5 w-3.5" />
                    {t.pitch.diffAccept}
                  </button>
                </div>
                <p className="w-full text-xs opacity-80">{t.pitch.scriptPreview.acceptWholeSlide}</p>
                {pendingSlideProposal.saveError && <p role="alert" className="w-full text-red-600 dark:text-red-300">{pendingSlideProposal.saveError}</p>}
              </div>
            )}

            <div className="relative min-h-0 flex-1 overflow-hidden">
              {pendingSlideProposal && proposalView === "script" ? (
                <div ref={scriptComparisonRef} role="region" tabIndex={0} aria-label={t.pitch.scriptPreview.title} className="h-full min-w-0 space-y-6 overflow-y-auto overscroll-contain p-4 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500 sm:p-6">
                  <SpeakerScriptPreview before={pendingSlideProposal.before.speakerNotes} after={pendingSlideProposal.after.speakerNotes} isDark={isDark} />
                  <PitchProposalChanges before={pendingSlideProposal.before} after={pendingSlideProposal.after}
                    beforeQa={pendingSlideProposal.qaBefore} afterQa={pendingSlideProposal.qaAfter} isDark={isDark} />
                </div>
              ) : overviewGridOpen ? (
                <div ref={studioOverviewRef} id={overviewId} role="region" aria-label={t.pitch.overviewGridTitle} className="flex h-full flex-col overflow-y-auto p-3 sm:p-6">
                  <div className="mb-4 flex items-center justify-between">
                    <div className="flex items-center gap-2 text-xs font-bold">
                      <LayoutGrid className="h-4 w-4 text-indigo-500" />
                      <span>{t.pitch.overviewGridTitle}</span>
                      <span className="font-mono opacity-60">({slides.length})</span>
                    </div>
                    <button
                      type="button"
                      onClick={closeOverview}
                      aria-label={t.pitch.closeOverview}
                      className="min-h-11 rounded-full border border-current/20 px-3 py-1 text-xs font-medium hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-indigo-500 dark:hover:bg-white/10"
                    >
                      {t.pitch.closePanel}
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
                    {slides.map((sl, idx) => (
                      <div
                        key={`overview:${idx}`}
                        className={`group flex min-w-0 flex-col overflow-hidden rounded-xl border p-2.5 transition ${
                          idx === safeSlideIdx
                            ? "border-indigo-500 bg-indigo-500/10 ring-1 ring-indigo-500/40"
                            : isDark
                              ? "border-white/10 bg-white/[0.03] hover:border-white/25"
                              : "border-slate-200 bg-white hover:border-slate-300"
                        } ${sl.hidden ? "opacity-55" : ""}`}
                      >
                        <button
                          type="button"
                          aria-label={t.pitch.goToSlide(idx + 1, sl.headline)}
                          aria-current={idx === safeSlideIdx ? "true" : undefined}
                          onClick={() => {
                            setSlideIdx(idx);
                            closeOverview();
                          }}
                          className="flex w-full min-w-0 flex-col items-center rounded-lg text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500"
                        >
                          <SlideThumbnail
                            doc={doc}
                            sheetId={sheet.id}
                            slide={sl}
                            theme={activeTheme}
                            slideIndex={idx}
                            totalSlides={slides.length}
                            locale={locale}
                            eager={idx === safeSlideIdx}
                          />
                          <div className="mt-2 flex w-full items-center justify-between gap-2 text-[11px]">
                            <span className="truncate font-semibold">
                              <span className="mr-1.5 font-mono opacity-65">
                                {String(idx + 1).padStart(2, "0")}
                              </span>
                              {sl.headline}
                            </span>
                            {sl.hidden && <EyeOff className="h-3 w-3 shrink-0 opacity-65" />}
                          </div>
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                currentSlide && (
                  <div className="flex h-full min-h-0 min-w-0 flex-col">
                  <div className="relative min-h-0 flex-1">
                  <SlideStage
                    doc={doc}
                    sheetId={sheet.id}
                    slide={studioSlide}
                    theme={activeTheme}
                    slideIndex={safeSlideIdx}
                    sourceSlideIndex={safeSlideIdx}
                    totalSlides={slides.length}
                    locale={locale}
                    mode="studio"
                    showEpistemicBadges={showBadges}
                    readOnly={readOnly || deckStreaming || Boolean(pendingSlideProposal)}
                    onPatchSlide={handlePatchCurrentSlide}
                    onJumpToTopic={onJumpToTopic ? handleJump : undefined}
                    onResearchGap={canResearchGap && !deckStreaming && !pendingSlideProposal ? (tr) => void handleTriggerGapResearch(tr) : undefined}
                    onOpenImagePicker={!readOnly && !deckStreaming && !pendingSlideProposal ? (tr) => {
                      imagePickerOpenerRef.current =
                        typeof document !== "undefined" && document.activeElement instanceof HTMLElement
                          ? document.activeElement
                          : null;
                      setImageUploadError(null);
                      setActiveImagePicker(tr);
                      activeImagePickerRef.current = tr;
                      imagePickerTargetRef.current = currentTarget;
                    } : undefined}
                  />
                  </div>
                  {pendingSlideProposal && (
                    <div className="max-h-[35%] shrink-0 overflow-y-auto border-t border-current/10 p-3">
                      <PitchProposalChanges before={pendingSlideProposal.before} after={pendingSlideProposal.after}
                        beforeQa={pendingSlideProposal.qaBefore} afterQa={pendingSlideProposal.qaAfter} isDark={isDark} />
                    </div>
                  )}
                  </div>
                )
              )}

              {/* Studio Slide / Card Visual Image Picker Popover */}
              {activeImagePicker && !readOnly && (
                <div
                  role="dialog"
                  aria-label={t.pitch.imagePickerTitle}
                  className={`absolute bottom-4 right-4 z-40 w-[400px] max-w-[92vw] rounded-2xl border p-4 text-xs shadow-2xl backdrop-blur-xl ${
                    isDark ? "border-white/15 bg-[#121725]/95 text-slate-100" : "border-slate-200 bg-white/95 text-slate-900"
                  }`}
                >
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-bold text-indigo-500">
                      <ImageIcon className="h-3.5 w-3.5" />
                      {t.pitch.imagePickerTitle}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {(activeImagePicker.currentResourceId || activeImagePicker.currentImageUrl) && (
                        <button
                          type="button"
                          onClick={() => {
                            if (applyImageSelection(activeImagePicker, null)) dismissImagePicker();
                          }}
                          className="rounded-full border border-red-400/40 px-2.5 py-0.5 text-[11px] font-semibold text-red-500 hover:bg-red-500/10"
                        >
                          {t.pitch.removeImageBtn}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => dismissImagePicker(true)}
                        aria-label={t.pitch.closePanel}
                        className="rounded p-1 opacity-70 hover:bg-black/10 hover:opacity-100 dark:hover:bg-white/10"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Upload Local Image */}
                  <div className="mb-3">
                    <label
                      className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-dashed px-3 py-2 text-[11.5px] font-semibold transition ${
                        isDark
                          ? "border-white/20 hover:border-indigo-400 hover:bg-indigo-500/10"
                          : "border-slate-300 hover:border-indigo-400 hover:bg-indigo-50"
                      }`}
                    >
                      {imageUploadBusy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-500" />
                      ) : (
                        <Plus className="h-3.5 w-3.5 text-indigo-500" />
                      )}
                      <span>{t.pitch.uploadImageBtn}</span>
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/svg+xml"
                        disabled={imageUploadBusy}
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          e.target.value = "";
                          if (!file) return;
                          const picker = activeImagePicker;
                          const isCurrentPicker = () => mountedRef.current && !readOnlyRef.current && !deckStreamingRef.current && activeImagePickerRef.current === picker;
                          const decodeFailure = isChineseLocale(locale)
                            ? "无法读取此图片，请选择有效的图片后重试。"
                            : "This image could not be read. Choose a valid image and try again.";
                          setImageUploadBusy(true);
                          setImageUploadError(null);
                          void processImageFileForTopic(file)
                            .then((res) => {
                              if (!isCurrentPicker()) return;
                              if (!res.ok) {
                                setImageUploadError(res.error === "UNSUPPORTED_IMAGE_MIME"
                                  ? t.topic.unsupportedImageMime
                                  : res.error === "IMAGE_TOO_LARGE" ? t.topic.imageTooLarge : decodeFailure);
                                return;
                              }
                              const resourceId = `img-${res.sha256.slice(0, 16)}`;
                              const asset: InlineAsset = {
                                resourceId,
                                mimeType: res.mimeType,
                                dataBase64: res.dataBase64,
                                width: res.assetWidth,
                                height: res.assetHeight,
                                sha256: res.sha256,
                              };
                              // Pass asset atomically alongside the slide patch so gcUnreferencedAssets preserves it
                              const saved = applyImageSelection(picker, {
                                imageResourceId: resourceId,
                                imageAlt: file.name.slice(0, 120),
                                asset,
                              });
                              if (saved) dismissImagePicker();
                            })
                            .catch(() => {
                              if (isCurrentPicker()) setImageUploadError(decodeFailure);
                            })
                            .finally(() => {
                              if (isCurrentPicker()) setImageUploadBusy(false);
                            });
                        }}
                      />
                    </label>
                  </div>

                  {imageUploadError && <p role="alert" className="mb-3 text-red-500">{imageUploadError}</p>}

                  <div className="max-h-64 space-y-3 overflow-y-auto pr-0.5">
                    {/* Mindmap Assets */}
                    {Object.keys(doc.assets).length > 0 && (
                      <div>
                        <div className="mb-1.5 text-[10.5px] font-bold uppercase tracking-wider opacity-65">
                          {t.pitch.imagePickerMapAssets}
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                          {Object.values(doc.assets).map((asset) => {
                            const src = resolveInlineAssetImageSrc(asset);
                            if (!src) return null;
                            const isSelected = activeImagePicker.currentResourceId === asset.resourceId;
                            return (
                              <button
                                key={asset.resourceId}
                                type="button"
                                onClick={() => {
                                  if (applyImageSelection(activeImagePicker, { imageResourceId: asset.resourceId })) dismissImagePicker();
                                }}
                                className={`overflow-hidden rounded-lg border p-0.5 transition ${
                                  isSelected
                                    ? "border-indigo-500 ring-2 ring-indigo-500/40"
                                    : isDark
                                      ? "border-white/15 hover:border-white/35"
                                      : "border-slate-200 hover:border-indigo-400"
                                }`}
                              >
                                <img
                                  src={src}
                                  alt={asset.resourceId}
                                  className="h-16 w-full rounded object-cover"
                                />
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Web-Searched Verified Images from Current Session */}
                    {discoveredWebImages.length > 0 && (
                      <div>
                        <div className="mb-1.5 text-[10.5px] font-bold uppercase tracking-wider opacity-65">
                          {t.pitch.imagePickerWebAssets}
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                          {discoveredWebImages.map((img) => {
                            const isSelected = activeImagePicker.currentImageUrl === img.imageUrl;
                            return (
                              <button
                                key={img.imageUrl}
                                type="button"
                                title={img.title || img.domain || img.imageUrl}
                                onClick={() => {
                                  const saved = applyImageSelection(activeImagePicker, {
                                    imageUrl: img.imageUrl,
                                    imageSourceUrl: img.sourceUrl,
                                    imageAlt: img.title?.slice(0, 160),
                                  });
                                  if (saved) dismissImagePicker();
                                }}
                                className={`overflow-hidden rounded-lg border p-0.5 text-left transition ${
                                  isSelected
                                    ? "border-indigo-500 ring-2 ring-indigo-500/40"
                                    : isDark
                                      ? "border-white/15 hover:border-white/35"
                                      : "border-slate-200 hover:border-indigo-400"
                                }`}
                              >
                                <img
                                  src={img.imageUrl}
                                  alt={img.title ?? ""}
                                  className="h-16 w-full rounded object-cover"
                                />
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Opt-In Web Gap Research Result Popover */}
              {gapResearch && (
                <div
                  role="dialog"
                  aria-label={t.pitch.gapResultHeading}
                  className={`absolute bottom-4 right-4 z-40 w-96 max-w-[92vw] rounded-2xl border p-4 text-xs shadow-2xl backdrop-blur-xl ${
                    isDark ? "border-white/15 bg-[#121725]/95 text-slate-100" : "border-slate-200 bg-white/95 text-slate-900"
                  }`}
                >
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-bold text-indigo-500">
                      <Globe className="h-3.5 w-3.5" />
                      {t.pitch.gapResultHeading}
                    </span>
                    <button
                      type="button"
                      onClick={() => dismissGapResearch(true)}
                      aria-label={t.pitch.closePanel}
                      className="rounded p-1 opacity-70 hover:bg-black/10 hover:opacity-100 dark:hover:bg-white/10"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  {gapResearch.loading ? (
                    <div className="flex items-center gap-2 py-4 opacity-80">
                      <Loader2 className="h-4 w-4 animate-spin text-indigo-500" />
                      <span>{t.pitch.researchingGap}</span>
                    </div>
                  ) : gapResearch.error ? (
                    <p className="text-red-500">{gapResearch.error}</p>
                  ) : gapResearch.result ? (
                    <div className="space-y-2.5">
                      {(!gapResearch.result.usedWebSearch ||
                        gapResearch.result.epistemic !== "source" ||
                        gapResearch.result.citations.length === 0) && (
                        <div className="rounded-lg bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-600 dark:text-amber-300">
                          {gapResearch.result.caveat ||
                            gapResearch.result.degradedReason ||
                            t.pitch.gapDegradedNotice}
                        </div>
                      )}
                      <p className="leading-relaxed">{gapResearch.result.candidateText}</p>
                      {gapResearch.result.citations.length > 0 && (
                        <ul className="space-y-1 text-[11px] opacity-80">
                          {gapResearch.result.citations.map((cit, i) => (
                            <li key={cit.id || i} className="truncate">
                              • {cit.sourceName}
                              {cit.url ? ` (${cit.url})` : ""}
                            </li>
                          ))}
                        </ul>
                      )}
                      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                        {gapResearch.result.citations.length > 0 && (
                          <button
                            type="button"
                            onClick={() => openWriteBackReview(gapResearch.result?.citations)}
                            className="inline-flex items-center gap-1 rounded-full border border-current/20 px-3 py-1 font-semibold hover:bg-black/5 dark:hover:bg-white/10"
                          >
                            <GitBranch className="h-3 w-3" />
                            {t.pitch.gapSyncToMindmap}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            if (!canEditTarget(gapResearch.target) || gapResearch.target.document !== storeApi.getState().doc) {
                              rejectStaleEdit();
                              return;
                            }
                            if (gapResearch.trigger.applyToSlide(gapResearch.result!)) setGapResearch(null);
                          }}
                          className="inline-flex items-center gap-1 rounded-full bg-indigo-600 px-3 py-1 font-semibold text-white hover:bg-indigo-500"
                        >
                          <Check className="h-3 w-3" />
                          {gapResearch.result.epistemic === "source" && gapResearch.result.citations.length > 0
                            ? t.pitch.gapApplyToSlide
                            : isChineseLocale(locale)
                              ? "按综合推理应用"
                              : "Apply as Synthesis"}
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              )}

              {/* Atomic Slide -> Mindmap Write-Back Review Popover */}
              {writeBackOpen && (
                <div
                  role="dialog"
                  aria-label={t.pitch.syncMindmapTitle}
                  className={`absolute bottom-4 left-4 z-40 w-[420px] max-w-[92vw] rounded-2xl border p-4 text-xs shadow-2xl backdrop-blur-xl ${
                    isDark ? "border-white/15 bg-[#121725]/95 text-slate-100" : "border-slate-200 bg-white/95 text-slate-900"
                  }`}
                >
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-bold">
                      <GitBranch className="h-3.5 w-3.5 text-indigo-500" />
                      {t.pitch.syncMindmapTitle}
                    </span>
                    <button
                      type="button"
                      onClick={() => dismissWriteBack(true)}
                      aria-label={t.pitch.closePanel}
                      className="rounded p-1 opacity-70 hover:bg-black/10 hover:opacity-100 dark:hover:bg-white/10"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  {writeBackProposals.length === 0 ? (
                    <p className="py-3 opacity-70">{t.pitch.syncMindmapEmpty}</p>
                  ) : (
                    <div className="space-y-2">
                      <div className="max-h-52 space-y-1.5 overflow-y-auto pr-1">
                        {writeBackProposals.map((prop) => (
                          <label
                            key={prop.id}
                            className={`flex cursor-pointer items-start gap-2 rounded-xl border p-2.5 ${
                              isDark ? "border-white/10 bg-white/[0.03]" : "border-slate-200 bg-slate-50"
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={Boolean(writeBackSelected[prop.id])}
                              onChange={(e) =>
                                setWriteBackSelected((prev) => ({ ...prev, [prop.id]: e.target.checked }))
                              }
                              className="mt-0.5"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="font-semibold">{prop.title}</div>
                              {prop.detail && <div className="mt-0.5 opacity-75">{prop.detail}</div>}
                            </div>
                          </label>
                        ))}
                      </div>
                      <div className="flex justify-end gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => dismissWriteBack(true)}
                          className="rounded-full border border-current/20 px-3 py-1 font-semibold hover:bg-black/5 dark:hover:bg-white/10"
                        >
                          {t.pitch.closePanel}
                        </button>
                        <button
                          type="button"
                          onClick={handleApplyWriteBack}
                          className="inline-flex items-center gap-1 rounded-full bg-indigo-600 px-3.5 py-1 font-semibold text-white hover:bg-indigo-500"
                        >
                          <Check className="h-3.5 w-3.5" />
                          {t.pitch.syncMindmapApply}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Bottom Collapsible Speaker Notes / Anticipated Q&A / Jump to Topic Drawer */}
            <div
              data-pitch-footer=""
              className={`shrink-0 border-t ${
                isDark ? "border-white/10 bg-[#0f131d]" : "border-slate-200 bg-white"
              }`}
            >
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-1.5 text-xs sm:px-4">
                <div className="flex w-full min-w-0 flex-none flex-wrap items-center gap-1 sm:w-auto sm:flex-1 sm:gap-2">
                  <button
                    ref={footerNotesTriggerRef}
                    type="button"
                    data-pitch-action="notes"
                    aria-expanded={drawerOpen && drawerTab === "notes"}
                    onClick={() => {
                      setProposalView("slide");
                      setDrawerOpen((open) => pendingSlideProposal && proposalView === "script" ? true : drawerTab === "notes" ? !open : true);
                      setDrawerTab("notes");
                    }}
                    className="inline-flex min-h-11 min-w-11 items-center gap-1 rounded-full px-2 font-semibold hover:text-indigo-500 focus-visible:outline-2 focus-visible:outline-indigo-500"
                  >
                    {drawerOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
                    <FileText className="h-3.5 w-3.5" />
                    {t.pitch.notesTab}
                  </button>
                  <button
                    type="button"
                    data-pitch-action="qa"
                    aria-expanded={drawerOpen && drawerTab === "qa"}
                    onClick={() => {
                      setProposalView("slide");
                      setDrawerTab("qa");
                      setDrawerOpen(true);
                    }}
                    className={`inline-flex min-h-11 min-w-11 items-center gap-1 rounded-full px-2 py-1.5 text-xs font-medium focus-visible:outline-2 focus-visible:outline-indigo-500 ${
                      drawerOpen && drawerTab === "qa"
                        ? "bg-indigo-500/15 text-indigo-500"
                        : "opacity-70 hover:opacity-100"
                    }`}
                  >
                    <MessageSquareText className="h-3 w-3" />
                    {t.pitch.qaTab} ({resolvedDeck.qaBrief?.length ?? 0})
                  </button>
                  <div className="hidden min-w-0 flex-wrap items-center gap-2 sm:flex">{renderFooterSecondaryActions(false)}</div>
                </div>

                {/* More actions + Prev / Next + Present shortcut */}
                <div className="flex w-full shrink-0 items-center justify-end gap-1 sm:ml-auto sm:w-auto">
                  {hasFooterSecondaryActions && <Popover.Root open={footerActionsOpen} onOpenChange={setFooterActionsOpen} modal>
                    <Popover.Trigger asChild>
                      <button ref={footerMoreTriggerRef} type="button" data-pitch-action="more" aria-label={t.toolbar.more} title={t.toolbar.more}
                        className="mr-auto inline-flex min-h-11 min-w-11 items-center justify-center rounded-full border border-current/15 hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-indigo-500 sm:hidden dark:hover:bg-white/10">
                        <MoreHorizontal className="h-4 w-4" />
                      </button>
                    </Popover.Trigger>
                    <Popover.Portal>
                      <Popover.Content aria-modal="true" data-pitch-footer-actions="" data-editor-theme={isDark ? "dark" : "light"}
                        aria-label={t.toolbar.more} side="top" align="start" sideOffset={8} collisionPadding={12}
                        onCloseAutoFocus={event => {
                          // Resizing across sm hides the mobile trigger while its popover can remain open.
                          const trigger = footerMoreTriggerRef.current;
                          if (trigger && trigger.offsetParent !== null) return;
                          event.preventDefault();
                          (footerNotesTriggerRef.current ?? rootRef.current)?.focus({ preventScroll: true });
                        }}
                        className={`lm-editor-theme z-[95] w-max max-w-[calc(100vw-1.5rem)] space-y-2 rounded-xl border p-2 shadow-xl outline-none ${barBg}`}>
                        {renderFooterSecondaryActions(true)}
                      </Popover.Content>
                    </Popover.Portal>
                  </Popover.Root>}
                  <button
                    type="button"
                    data-pitch-action="previous"
                    disabled={safeSlideIdx === 0}
                    aria-label={t.pitch.prevSlide}
                    onClick={() => setSlideIdx((i) => Math.max(0, i - 1))}
                    className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full hover:bg-black/10 focus-visible:outline-2 focus-visible:outline-indigo-500 disabled:opacity-30 dark:hover:bg-white/10"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <span className="whitespace-nowrap font-mono text-[11px] opacity-75">
                    {safeSlideIdx + 1} / {slides.length}
                  </span>
                  <button
                    type="button"
                    data-pitch-action="next"
                    disabled={safeSlideIdx >= slides.length - 1}
                    aria-label={t.pitch.nextSlide}
                    onClick={() => setSlideIdx((i) => Math.min(slides.length - 1, i + 1))}
                    className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full hover:bg-black/10 focus-visible:outline-2 focus-visible:outline-indigo-500 disabled:opacity-30 dark:hover:bg-white/10"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    data-pitch-action="present"
                    onClick={enterPresentation}
                    disabled={deckStreaming || presentableSlides.length === 0}
                    aria-label={t.pitch.modePresent}
                    title={t.pitch.modePresent}
                    className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full opacity-75 hover:bg-black/10 hover:opacity-100 focus-visible:outline-2 focus-visible:outline-indigo-500 dark:hover:bg-white/10"
                  >
                    <Maximize2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {drawerOpen && currentSlide && (
                <div className="max-h-52 overflow-y-auto border-t border-current/10 px-4 py-3 text-xs">
                  {drawerTab === "notes" ? (
                    <div className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2">
                      <div className="min-w-0 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold">{t.pitch.speakerNotesTitle}</span>
                          <button type="button" aria-haspopup="dialog" data-pitch-action="script"
                            disabled={deckStreaming || slideOpLoading || Boolean(pendingSlideProposal) || Boolean(gapResearch?.loading) || imageUploadBusy}
                            onClick={event => openSourceEditor("notes", event.currentTarget)}
                            className="min-h-11 min-w-11 rounded-full border border-current/20 px-3 py-1.5 font-semibold hover:bg-black/5 disabled:opacity-50 dark:hover:bg-white/10">
                            {readOnly ? t.pitch.sourceEditor.viewNotes : t.pitch.sourceEditor.openNotes}
                          </button>
                        </div>
                        {pendingSlideProposal && <p className="text-xs opacity-75">{t.pitch.scriptPreview.editLocked}</p>}
                        <SpeakerScriptView notes={studioSlide.speakerNotes} isDark={isDark}
                          source={pendingSlideProposal ? diffViewMode : "current"} />
                      </div>
                      <div className="min-w-0 space-y-3">
                        <div>
                          <h3 className="font-semibold">{t.pitch.scriptPreview.deliveryNotes}</h3>
                          <p className="mt-1 text-[11px] opacity-70">{t.pitch.scriptPreview.deliveryDescription}</p>
                        </div>
                        {studioNotes?.overflowText && <div className="rounded-lg border border-current/10 p-2 text-[11px] whitespace-pre-wrap [overflow-wrap:anywhere]">{studioNotes.overflowText}</div>}
                        {(studioNotes?.caveatsAndSources.length ?? 0) > 0 && (
                          <ul className="space-y-1 text-[11px] opacity-85">
                            {studioNotes?.caveatsAndSources.map((source, index) => <li key={index} className="flex items-start gap-1">
                              <ListChecks className="mt-0.5 h-3 w-3 shrink-0 opacity-60" />
                              <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{source}</span>
                            </li>)}
                          </ul>
                        )}
                        <ChartDataNotes sections={studioChartData} locale={locale} />
                        {(studioSlide.sourceCitations?.length ?? 0) > 0 && <div className="space-y-2">
                          <h3 className="font-semibold">{t.evidence.drawerAria}</h3>
                          {studioSlide.sourceCitations?.map((citation) => <details key={citation.id} className="rounded-lg border border-current/10 p-2">
                            <summary className="cursor-pointer font-medium">{citation.sourceName}{citation.locator ? ` · ${citation.locator}` : ""}</summary>
                            {citation.quote && <blockquote className="mt-2 whitespace-pre-wrap [overflow-wrap:anywhere]">{citation.quote}</blockquote>}
                            {citation.url && <a className="mt-2 block break-all underline" href={citation.url} target="_blank" rel="noopener noreferrer">{citation.url}</a>}
                          </details>)}
                        </div>}
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {!resolvedDeck.qaBrief || resolvedDeck.qaBrief.length === 0 ? (
                        <p className="opacity-65">{t.pitch.noQaItems}</p>
                      ) : (
                        resolvedDeck.qaBrief.map((qa) => (
                          <div
                            key={qa.id}
                            className={`rounded-xl border p-3 ${
                              isDark ? "border-white/10 bg-white/[0.03]" : "border-slate-200 bg-slate-50"
                            }`}
                          >
                            <div className="mb-1 flex items-center gap-2">
                              <span className="rounded-full bg-indigo-500/15 px-2 py-0.5 text-[10px] font-bold text-indigo-500">
                                {qa.persona}
                              </span>
                              <span className="font-bold">{qa.question}</span>
                            </div>
                            <p className="opacity-85">{qa.suggestedAnswer.text}</p>
                            {qa.prepGap && (
                              <p className="mt-1 text-[11px] text-amber-500">
                                {qa.prepGap}
                              </p>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {meetingReview && <PresentationPanel title={t.pitch.meetingMemory} closeLabel={t.pitch.backToStudio} returnTo={meetingTrigger} onClose={() => setMeetingReview(null)}>
        <MeetingReview sheet={sheet} slides={slides} current={currentSlide} records={meetingRecords} update={setMeetingRecords}
          readOnly={readOnly} onApply={applyMeeting} onStart={pages => startRoute({ kind: "deep", pages, cues: new Map() })} />
      </PresentationPanel>}
      {directorOpen && <PresentationPanel title={t.pitch.director} closeLabel={t.pitch.backToStudio} returnTo={directorTrigger} onClose={() => setDirectorOpen(false)}>
        <DirectorPanel slides={directorSlides} initialAudience={resolvedDeck.intent?.audience}
          ai={hasAi && !sourceSession && !sheet.sourceTask ? aiRuntime : undefined} onStart={startRoute} />
      </PresentationPanel>}
      {sourceEditorPanel}
    </div>
  );
};
