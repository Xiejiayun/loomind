import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  GitBranch,
  Globe,
  GripVertical,
  LayoutTemplate,
  ListChecks,
  Loader2,
  Maximize2,
  MessageSquareText,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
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
  computeDeckStaleness,
  extractPitchSignals,
  generateId,
  getPitchDeckByteUsage,
  getPresentationTheme,
  guardStalePitchSlidesForDelivery,
  inspectPitchExportReadiness,
  isChineseLocale,
  PITCH_THEME_LIST,
  scoreDeckRhythm,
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
  researchPitchGap,
  runPitchSlideOp,
  synthesizePitchDeck,
  type AiProposalItem,
  type PitchGapResearchResult,
  type PitchSlideOp,
} from "@loomind/ai";
import type { EditorAiRuntime } from "../ai-runtime.js";
import { isImeComposingEvent } from "../chrome/input-guards.js";
import { useMindmapStore } from "../context.js";
import { useEditorI18n } from "../i18n.js";
import { useExportAction } from "../use-export-action.js";
import {
  convertSlideArchetype,
  getCompatibleArchetypes,
  resolveActivePitchDeck,
} from "./compiler.js";
import type { GapResearchTrigger } from "./SlideRenderer.js";
import { SlideStage, SlideThumbnail } from "./SlideStage.js";
import { StoryboardPanel } from "./StoryboardPanel.js";

// ============================================================================
// PitchOverlay: 3-Mode Interactive Pitch Studio (Setup / Studio / Present)
// - Offline-first: resolves persisted `sheet.pitchDeck` or compiles 0ms offline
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

interface PendingSlideProposal {
  slideId: string;
  op: PitchSlideOp;
  before: PitchSlideV2;
  after: PitchSlideV2;
  qaAdditions?: PitchQaItem[];
}

interface ActiveGapResearch {
  trigger: GapResearchTrigger;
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
  actionLabels: { drag: string; duplicate: string; del: string };
  onSelect: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

const SortableThumbItem: React.FC<SortableThumbItemProps> = ({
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
  onSelect,
  onDuplicate,
  onDelete,
}) => {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: slide.slideId,
    disabled: readOnly,
  });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`group relative rounded-xl border p-2 transition ${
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
              type="button"
              {...attributes}
              {...listeners}
              aria-label={actionLabels.drag}
              title={actionLabels.drag}
              className="cursor-grab rounded p-0.5 opacity-40 hover:opacity-100 active:cursor-grabbing"
            >
              <GripVertical className="h-3 w-3" />
            </button>
          )}
          <span className="font-mono font-bold opacity-75">
            {String(index + 1).padStart(2, "0")}
          </span>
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
                onDuplicate();
              }}
              aria-label={actionLabels.duplicate}
              title={actionLabels.duplicate}
              className="rounded p-0.5 hover:bg-black/10 dark:hover:bg-white/10"
            >
              <Copy className="h-3 w-3" />
            </button>
            {total > 1 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete();
                }}
                aria-label={actionLabels.del}
                title={actionLabels.del}
                className="rounded p-0.5 hover:bg-red-500/15 hover:text-red-500"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            )}
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={onSelect}
        className="block w-full text-left outline-none"
      >
        <SlideThumbnail
          doc={doc}
          sheetId={sheetId}
          slide={slide}
          theme={theme}
          slideIndex={index}
          totalSlides={total}
          locale={locale}
          width={184}
        />
      </button>
    </div>
  );
};

export const PitchOverlay: React.FC<PitchOverlayProps> = ({
  appearance,
  readOnly = false,
  aiRuntime,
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
      onJumpToTopic={onJumpToTopic}
    />
  );
};

const PitchOverlayContent: React.FC<PitchOverlayProps> = ({
  appearance,
  readOnly = false,
  aiRuntime,
  onJumpToTopic,
}) => {
  const setPitchMode = useMindmapStore((s) => s.setPitchMode);
  const dispatch = useMindmapStore((s) => s.dispatch);
  const adapter = useMindmapStore((s) => s.adapter);
  const doc = useMindmapStore((s) => s.doc);
  const { locale, t } = useEditorI18n();

  const sheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
  const isDark = appearance === "dark";
  const hasAi = Boolean(aiRuntime?.transport && !readOnly);

  const [mode, setMode] = useState<PitchStudioMode>("studio");
  const [slideIdx, setSlideIdx] = useState(0);
  const [railOpen, setRailOpen] = useState(() =>
    typeof window === "undefined" ? true : window.innerWidth >= 768,
  );
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<"notes" | "qa">("notes");
  const [presentNotesOpen, setPresentNotesOpen] = useState(false);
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
  const [gapResearch, setGapResearch] = useState<ActiveGapResearch | null>(null);
  const [writeBackOpen, setWriteBackOpen] = useState(false);
  const [writeBackProposals, setWriteBackProposals] = useState<AiProposalItem[]>([]);
  const [writeBackSelected, setWriteBackSelected] = useState<Record<string, boolean>>({});
  const [writeBackNotice, setWriteBackNotice] = useState<string | null>(null);
  const [exportWarning, setExportWarning] = useState<PitchExportReadinessSummary | null>(null);

  // Storyboard / AI states
  const digest = useMemo(() => extractPitchSignals(doc, sheet.id), [doc, sheet.id]);
  const [intent, setIntent] = useState<PitchIntentConfig>(() =>
    sheet.pitchDeck?.intent ?? defaultPitchIntentForSheet(doc, sheet.id, locale),
  );
  const [contextBooster, setContextBooster] = useState("");
  const [outline, setOutline] = useState<PitchOutline | null>(null);
  const [gapFills, setGapFills] = useState<Record<number, string>>({});
  const [outlineLoading, setOutlineLoading] = useState(false);
  const [deckStreaming, setDeckStreaming] = useState(false);
  const [streamProgress, setStreamProgress] = useState({ done: 0, total: 0 });
  const [slideOpLoading, setSlideOpLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [notesDraft, setNotesDraft] = useState("");
  const [notesFocused, setNotesFocused] = useState(false);
  const [openingHookDraft, setOpeningHookDraft] = useState("");
  const [openingHookFocused, setOpeningHookFocused] = useState(false);

  const isAbortError = (err: unknown, signal: AbortSignal): boolean =>
    signal.aborted ||
    (err instanceof AiClientError && err.code === "ABORTED") ||
    (err as Error)?.name === "AbortError";

  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const rootRef = useRef<HTMLDivElement>(null);
  const menusRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const openingHookTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openingHookCoalesceRef = useRef<string | null>(null);
  const brandAccentTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { status: exportStatus, runExport } = useExportAction();

  // Resolve active PitchDeckV2 (streaming draft > persisted sheet.pitchDeck > offline 0ms smart compile)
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

  const staleness = useMemo(
    () => computeDeckStaleness(resolvedDeck, sheet),
    [resolvedDeck, sheet],
  );

  const rhythmScore = useMemo(() => scoreDeckRhythm(resolvedDeck.slides), [resolvedDeck.slides]);
  const byteUsage = useMemo(() => getPitchDeckByteUsage(resolvedDeck), [resolvedDeck]);

  const slides = resolvedDeck.slides;
  const safeSlideIdx = Math.max(0, Math.min(slideIdx, Math.max(0, slides.length - 1)));
  const currentSlide = slides[safeSlideIdx];

  // Clear slide-scoped transient overlays when navigating to a different slide so
  // pending proposals never silently lock other slides read-only and gap closures stay fresh.
  useEffect(() => {
    setPendingSlideProposal((prev) => (prev && prev.slideId !== currentSlide?.slideId ? null : prev));
    setGapResearch(null);
    setWriteBackOpen(false);
  }, [currentSlide?.slideId]);

  const currentTalkingPointsJoined = currentSlide?.speakerNotes.talkingPoints.join("\n") ?? "";
  useEffect(() => {
    if (!notesFocused) {
      setNotesDraft(currentTalkingPointsJoined);
    }
  }, [currentSlide?.slideId, currentTalkingPointsJoined, notesFocused]);

  const currentOpeningHook = currentSlide?.speakerNotes.openingHook ?? "";
  useEffect(() => {
    if (!openingHookFocused) {
      setOpeningHookDraft(currentOpeningHook);
    }
  }, [currentSlide?.slideId, currentOpeningHook, openingHookFocused]);

  useEffect(() => {
    mountedRef.current = true;
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    requestAnimationFrame(() => rootRef.current?.focus({ preventScroll: true }));
    return () => {
      mountedRef.current = false;
      if (openingHookTimerRef.current) {
        clearTimeout(openingHookTimerRef.current);
        openingHookTimerRef.current = null;
      }
      if (brandAccentTimerRef.current) {
        clearTimeout(brandAccentTimerRef.current);
        brandAccentTimerRef.current = null;
      }
      abortRef.current?.abort();
      if (returnFocusRef.current?.isConnected) {
        returnFocusRef.current.focus({ preventScroll: true });
      }
    };
  }, []);

  // Close custom toolbar menus on outside pointerdown
  useEffect(() => {
    if (!themeMenuOpen && !archetypeMenuOpen && !aiMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menusRef.current && e.target instanceof Node && !menusRef.current.contains(e.target)) {
        setThemeMenuOpen(false);
        setArchetypeMenuOpen(false);
        setAiMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [themeMenuOpen, archetypeMenuOpen, aiMenuOpen]);

  // Persist deck ONLY on explicit user edit / AI synthesis confirm
  const persistDeck = useCallback(
    (nextDeck: PitchDeckV2, coalesceKey?: string) => {
      if (readOnly || !mountedRef.current) return;
      dispatch(
        {
          type: "sheet/setPitchDeck",
          sheetId: sheet.id,
          pitchDeck: {
            ...nextDeck,
            updatedAt: new Date().toISOString(),
          },
        },
        coalesceKey ? { coalesceKey } : undefined,
      );
    },
    [dispatch, readOnly, sheet.id],
  );

  const handlePatchCurrentSlide = useCallback(
    (patch: Partial<PitchSlideV2>, opts?: { coalesceKey?: string; slideId?: string }) => {
      if (readOnly || !mountedRef.current) return;
      const targetSlideId = opts?.slideId ?? currentSlide?.slideId;
      if (!targetSlideId) return;
      const latestDeck = latestDeckRef.current;
      const updatedAt = new Date().toISOString();
      if (sheet.pitchDeck && sheet.pitchDeck.slides.some((s) => s.slideId === targetSlideId)) {
        dispatch(
          {
            type: "sheet/updatePitchSlide",
            sheetId: sheet.id,
            slideId: targetSlideId,
            patch,
            updatedAt,
          },
          opts?.coalesceKey ? { coalesceKey: opts.coalesceKey } : undefined,
        );
      } else {
        const nextSlides = latestDeck.slides.map((s) =>
          s.slideId === targetSlideId ? { ...s, ...patch, userEdited: true } : s,
        );
        persistDeck(
          {
            ...latestDeck,
            mode: latestDeck.mode === "ai_synthesized" ? "hybrid_edited" : latestDeck.mode,
            slides: nextSlides,
          },
          opts?.coalesceKey,
        );
      }
    },
    [readOnly, currentSlide?.slideId, sheet.pitchDeck, sheet.id, dispatch, persistDeck],
  );

  const commitOpeningHook = useCallback(
    (nextValue: string, slideSnapshot?: PitchSlideV2) => {
      const targetSlide = slideSnapshot ?? currentSlide;
      if (!targetSlide) return;
      const trimmed = nextValue.slice(0, 400);
      if (trimmed === (targetSlide.speakerNotes.openingHook ?? "")) return;
      const coalesceKey = openingHookCoalesceRef.current ?? `pitch-hook:${targetSlide.slideId}`;
      handlePatchCurrentSlide(
        {
          speakerNotes: {
            ...targetSlide.speakerNotes,
            openingHook: trimmed,
          },
        },
        { coalesceKey, slideId: targetSlide.slideId },
      );
    },
    [currentSlide, handlePatchCurrentSlide],
  );

  const handleSelectTheme = (themeId: PresentationThemeId) => {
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
    setPreviewBrandAccent(accent ?? null);
    if (brandAccentTimerRef.current) {
      clearTimeout(brandAccentTimerRef.current);
      brandAccentTimerRef.current = null;
    }
    if (readOnly) return;
    const commitAccent = () => {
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

  const handleAddSlide = () => {
    if (readOnly || slides.length >= 30) return;
    const newSlide: PitchSlideV2 = {
      slideId: generateId("slide"),
      archetype: "structured-list",
      variant: "clean-list",
      scqaStage: "evidence",
      eyebrow: t.pitch.customSlideEyebrow,
      headline: t.pitch.newSlideTitle,
      headlineEpistemic: "synthesis",
      subheadline: t.pitch.newSlideSubtitle,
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
      speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
      sourceTopicIds: [],
      sourceHashes: {},
      userEdited: true,
    };
    const insertAt = safeSlideIdx + 1;
    const nextSlides = [...slides.slice(0, insertAt), newSlide, ...slides.slice(insertAt)];
    persistDeck({ ...resolvedDeck, slides: nextSlides });
    setSlideIdx(insertAt);
  };

  const handleDuplicateSlide = (idx: number) => {
    if (readOnly || slides.length >= 30) return;
    const target = slides[idx];
    if (!target) return;
    const copy = cloneSlideWithFreshIds(target);
    const nextSlides = [...slides.slice(0, idx + 1), copy, ...slides.slice(idx + 1)];
    persistDeck({ ...resolvedDeck, slides: nextSlides });
    setSlideIdx(idx + 1);
  };

  const handleDeleteSlide = (idx: number) => {
    if (readOnly || slides.length <= 1) return;
    const nextSlides = slides.filter((_, i) => i !== idx);
    persistDeck({ ...resolvedDeck, slides: nextSlides });
    setSlideIdx((prev) => Math.max(0, Math.min(prev, nextSlides.length - 1)));
  };

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
  );

  const handleThumbDragEnd = (event: DragEndEvent) => {
    if (readOnly) return;
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = slides.findIndex((s) => s.slideId === active.id);
    const newIndex = slides.findIndex((s) => s.slideId === over.id);
    if (oldIndex < 0 || newIndex < 0) return;
    const reordered = arrayMove(slides, oldIndex, newIndex);
    persistDeck({ ...resolvedDeck, slides: reordered });
    setSlideIdx(newIndex);
  };

  const buildCombinedContextNotes = (): string | undefined => {
    const gapNotes = Object.entries(gapFills)
      .filter(([, v]) => v.trim().length > 0)
      .map(([, v]) => `- ${v.trim()}`)
      .join("\n");
    const combined = [contextBooster.trim(), gapNotes].filter(Boolean).join("\n\n");
    return combined || undefined;
  };

  const handleSmartCompile = () => {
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
      persistDeck(nextDeck);
    }
    setSlideIdx(0);
    setMode("studio");
  };

  const handleGenerateStoryboard = async () => {
    if (!aiRuntime?.transport || readOnly) return;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setAiError(null);
    setOutlineLoading(true);
    try {
      const nextOutline = await generatePitchOutline({
        transport: aiRuntime.transport,
        doc,
        sheetId: sheet.id,
        intent: { ...intent, language: intent.language ?? locale },
        contextNotes: buildCombinedContextNotes(),
        locale,
        signal: ctrl.signal,
      });
      if (!mountedRef.current) return;
      setOutline(nextOutline);
      aiRuntime.onRefreshConfig?.();
    } catch (err) {
      if (!mountedRef.current) return;
      if (!isAbortError(err, ctrl.signal)) {
        setAiError(err instanceof Error && err.message ? err.message : t.pitch.aiErrorFallback);
      }
    } finally {
      if (mountedRef.current) {
        setOutlineLoading(false);
      }
    }
  };

  const handleGenerateDeck = async () => {
    if (!aiRuntime?.transport || !outline || readOnly) return;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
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
      intent: { ...intent, language: intent.language ?? locale },
      theme: {
        themeId: activeTheme.id,
        ...(effectiveBrandAccent ? { brandAccent: effectiveBrandAccent } : {}),
        showEpistemicBadges: showBadges,
      },
      slides: [],
      generatedAt: now,
    };

    try {
      const finalDeck = await synthesizePitchDeck({
        transport: aiRuntime.transport,
        doc,
        sheetId: sheet.id,
        outline,
        intent: { ...intent, language: intent.language ?? locale },
        contextNotes: buildCombinedContextNotes(),
        themeId: activeTheme.id,
        ...(effectiveBrandAccent ? { brandAccent: effectiveBrandAccent } : {}),
        showEpistemicBadges: showBadges,
        locale,
        signal: ctrl.signal,
        onSlide: (slide, idx, total) => {
          if (!mountedRef.current) return;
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
      if (!mountedRef.current) return;
      setStreamingDeck(null);
      persistDeck(finalDeck);
      setMode("studio");
      setSlideIdx(0);
      aiRuntime.onRefreshConfig?.();
    } catch (err) {
      if (!mountedRef.current) return;
      if (isAbortError(err, ctrl.signal)) {
        const partial = liveSlides.filter(Boolean);
        setStreamingDeck(null);
        if (partial.length > 0) {
          persistDeck({ ...baseDraft, slides: partial });
          setMode("studio");
        }
      } else {
        setStreamingDeck(null);
        setAiError(err instanceof Error && err.message ? err.message : t.pitch.aiErrorFallback);
      }
    } finally {
      if (mountedRef.current) {
        setDeckStreaming(false);
      }
    }
  };

  const handleRunSlideOp = async (slideOp: PitchSlideOp, targetArchetype?: SlideArchetype) => {
    setAiMenuOpen(false);
    if (!aiRuntime?.transport || !currentSlide || readOnly) return;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const targetSlideId = currentSlide.slideId;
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
        deck: latestDeckRef.current,
        slideId: targetSlideId,
        slideOp,
        targetAudience: intent.audience,
        ...(resolvedTargetArchetype ? { targetArchetype: resolvedTargetArchetype } : {}),
        contextNotes: buildCombinedContextNotes(),
        locale,
        signal: ctrl.signal,
      });
      if (!mountedRef.current) return;
      // Non-destructive diff preview: let user inspect Before <-> After and Accept or Discard
      setPendingSlideProposal({
        slideId: targetSlideId,
        op: slideOp,
        before: beforeSnapshot,
        after: res.slide,
        qaAdditions: res.qaAdditions,
      });
      setDiffViewMode("after");
      aiRuntime.onRefreshConfig?.();
    } catch (err) {
      if (!mountedRef.current) return;
      if (!isAbortError(err, ctrl.signal)) {
        setAiError(err instanceof Error && err.message ? err.message : t.pitch.aiErrorFallback);
      }
    } finally {
      if (mountedRef.current) {
        setSlideOpLoading(false);
      }
    }
  };

  const handleAcceptSlideProposal = () => {
    if (!pendingSlideProposal || readOnly) return;
    const latestDeck = latestDeckRef.current;
    const mergedQa = pendingSlideProposal.qaAdditions?.length
      ? [...(latestDeck.qaBrief ?? []), ...pendingSlideProposal.qaAdditions].slice(0, 12)
      : latestDeck.qaBrief;
    const nextSlides = latestDeck.slides.map((s) =>
      s.slideId === pendingSlideProposal.slideId ? pendingSlideProposal.after : s,
    );
    persistDeck({
      ...latestDeck,
      mode: "hybrid_edited",
      slides: nextSlides,
      ...(mergedQa ? { qaBrief: mergedQa } : {}),
    });
    if (pendingSlideProposal.qaAdditions?.length) {
      setDrawerOpen(true);
      setDrawerTab("qa");
    }
    setPendingSlideProposal(null);
  };

  const handleTriggerGapResearch = useCallback(
    async (trigger: GapResearchTrigger) => {
      if (!aiRuntime?.transport || !currentSlide || readOnly) return;
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      setAiError(null);
      setGapResearch({ trigger, loading: true });
      try {
        const result = await researchPitchGap({
          transport: aiRuntime.transport,
          doc,
          sheetId: sheet.id,
          deck: latestDeckRef.current,
          slideId: currentSlide.slideId,
          blockId: trigger.blockId,
          gapPrompt: trigger.gapPrompt,
          targetTopicId: trigger.targetTopicId,
          locale,
          signal: ctrl.signal,
        });
        if (!mountedRef.current) return;
        setGapResearch({ trigger, loading: false, result });
        aiRuntime.onRefreshConfig?.();
      } catch (err) {
        if (!mountedRef.current) return;
        if (isAbortError(err, ctrl.signal)) {
          setGapResearch(null);
        } else {
          setGapResearch({
            trigger,
            loading: false,
            error: err instanceof Error && err.message ? err.message : t.pitch.aiErrorFallback,
          });
        }
      }
    },
    [aiRuntime, currentSlide, readOnly, doc, sheet.id, locale, t.pitch.aiErrorFallback],
  );

  const openWriteBackReview = (extraCitations?: PitchGapResearchResult["citations"]) => {
    if (!currentSlide || readOnly) return;
    const proposals = buildSlideWriteBackProposals(doc, sheet.id, currentSlide, {
      action: "all",
      ...(extraCitations?.length ? { candidateCitations: extraCitations } : {}),
      locale,
    });
    const selected: Record<string, boolean> = {};
    for (const p of proposals) selected[p.id] = true;
    setWriteBackProposals(proposals);
    setWriteBackSelected(selected);
    setWriteBackNotice(null);
    setWriteBackOpen(true);
  };

  const handleApplyWriteBack = () => {
    if (readOnly) return;
    const chosen = writeBackProposals.filter((p) => writeBackSelected[p.id]);
    if (chosen.length === 0) {
      setWriteBackOpen(false);
      return;
    }
    const report = applyAiCommandsDetailed(
      adapter,
      sheet.id,
      chosen.map((p) => p.op),
      `pitch-writeback:${currentSlide?.slideId ?? sheet.id}:${Date.now()}`,
      locale,
    );
    setWriteBackOpen(false);
    setWriteBackNotice(t.pitch.syncMindmapApplied(report.appliedCount));
    setTimeout(() => {
      if (mountedRef.current) setWriteBackNotice(null);
    }, 3500);
  };

  const handleJump = (topicId: string) => {
    if (!onJumpToTopic) return;
    setPitchMode(false);
    onJumpToTopic(topicId);
  };

  // Keyboard navigation + modal focus trap (Present Mode & Studio Mode)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isImeComposingEvent(e)) return;

      // Keep Tab focus trapped inside the fullscreen Pitch dialog
      if (e.key === "Tab" && rootRef.current) {
        const focusables = getFocusableElements(rootRef.current);
        if (focusables.length > 0) {
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          const active = document.activeElement as HTMLElement | null;
          if (!active || !rootRef.current.contains(active)) {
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
        if (exportWarning) {
          setExportWarning(null);
          return;
        }
        if (gapResearch || writeBackOpen || pendingSlideProposal) {
          setGapResearch(null);
          setWriteBackOpen(false);
          setPendingSlideProposal(null);
          return;
        }
        if (themeMenuOpen || archetypeMenuOpen || aiMenuOpen) {
          setThemeMenuOpen(false);
          setArchetypeMenuOpen(false);
          setAiMenuOpen(false);
          return;
        }
        if (mode === "present") {
          setMode("studio");
          return;
        }
        if (!isEditingField) {
          setPitchMode(false);
        }
        return;
      }

      if (isEditingField || mode === "setup") return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.key === "n" || e.key === "N") {
        if (mode === "present") setPresentNotesOpen((v) => !v);
        else setDrawerOpen((v) => !v);
      } else if (e.key === "ArrowRight" || (mode === "present" && e.key === " ")) {
        e.preventDefault();
        setSlideIdx((i) => Math.min(slides.length - 1, i + 1));
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        setSlideIdx((i) => Math.max(0, i - 1));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    mode,
    slides.length,
    setPitchMode,
    themeMenuOpen,
    archetypeMenuOpen,
    aiMenuOpen,
    gapResearch,
    writeBackOpen,
    pendingSlideProposal,
    exportWarning,
  ]);

  const progressPct = ((safeSlideIdx + 1) / Math.max(1, slides.length)) * 100;
  const safeFileBase = sheet.title.replace(/[\\/:*?"<>|]/g, "_") || "mindmap";
  const compatibleArchetypes = currentSlide
    ? getCompatibleArchetypes(currentSlide.archetype, currentSlide)
    : [];

  const shellBg = isDark ? "bg-[#090b10] text-slate-100" : "bg-[#f4f5f8] text-slate-900";
  const barBg = isDark
    ? "border-white/10 bg-[#10131c]/95 text-slate-100"
    : "border-slate-200/90 bg-white/95 text-slate-800";

  const executePptxExport = () =>
    void runExport(async () => {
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
      });
    });

  const handleRequestPptxExport = () => {
    const readiness = inspectPitchExportReadiness(resolvedDeck, sheet);
    if (readiness.hasWarnings) {
      setExportWarning(readiness);
      return;
    }
    executePptxExport();
  };

  const presentSlide = useMemo(() => {
    if (mode !== "present" || !currentSlide) return currentSlide;
    const guarded = guardStalePitchSlidesForDelivery(
      { ...resolvedDeck, slides: [currentSlide] },
      sheet,
    );
    return guarded.slides[0] ?? currentSlide;
  }, [mode, currentSlide, resolvedDeck, sheet]);

  // --------------------------------------------------------------------------
  // PRESENT MODE: Ultra-clean fullscreen 16:9 playback
  // --------------------------------------------------------------------------
  if (mode === "present" && presentSlide) {
    return (
      <div
        ref={rootRef}
        data-editor-theme="dark"
        role="dialog"
        aria-modal="true"
        aria-label={t.toolbar.pitchTitle}
        tabIndex={-1}
        className="lm-editor-theme fixed inset-0 z-50 flex flex-col overflow-hidden bg-black text-white outline-none"
      >
        <div className="h-1 w-full bg-white/10">
          <div
            className="h-full bg-indigo-400 transition-all duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>

        <div className="relative flex min-h-0 flex-1 items-center justify-center p-2 sm:p-4">
          <SlideStage
            doc={doc}
            sheetId={sheet.id}
            slide={presentSlide}
            theme={activeTheme}
            slideIndex={safeSlideIdx}
            totalSlides={slides.length}
            locale={locale}
            mode="present"
            readOnly
          />
        </div>

        {/* Floating Minimal Present HUD */}
        <div className="fixed bottom-4 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 rounded-full border border-white/15 bg-black/70 px-3.5 py-1.5 text-xs text-white backdrop-blur-md">
          <button
            type="button"
            disabled={safeSlideIdx === 0}
            aria-label={t.pitch.prevSlide}
            onClick={() => setSlideIdx((i) => Math.max(0, i - 1))}
            className="rounded-full p-1 hover:bg-white/15 disabled:opacity-30"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <span className="px-1 font-mono font-semibold">
            {safeSlideIdx + 1} / {slides.length}
          </span>
          <button
            type="button"
            disabled={safeSlideIdx >= slides.length - 1}
            aria-label={t.pitch.nextSlide}
            onClick={() => setSlideIdx((i) => Math.min(slides.length - 1, i + 1))}
            className="rounded-full p-1 hover:bg-white/15 disabled:opacity-30"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
          <span className="mx-1 h-3.5 w-px bg-white/20" />
          <button
            type="button"
            onClick={() => setPresentNotesOpen((v) => !v)}
            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 hover:bg-white/15"
          >
            <FileText className="h-3.5 w-3.5" /> {t.pitch.notesBtn}
          </button>
          <button
            type="button"
            onClick={() => setMode("studio")}
            className="rounded-full px-2.5 py-0.5 hover:bg-white/15"
          >
            {t.pitch.backToStudio}
          </button>
          <button
            type="button"
            onClick={() => setPitchMode(false)}
            aria-label={t.pitch.exitTitle}
            title={t.pitch.exitTitle}
            className="rounded-full p-1 hover:bg-white/15"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {presentNotesOpen && (
          <div className="fixed bottom-16 right-6 z-50 w-96 max-w-[90vw] rounded-2xl border border-white/15 bg-[#121622]/95 p-4 text-xs text-slate-100 shadow-2xl backdrop-blur-xl">
            <div className="mb-2 font-bold">{t.pitch.speakerNotesTitle}</div>
            <div className="max-h-60 space-y-2 overflow-y-auto leading-relaxed opacity-90">
              {currentSlide.speakerNotes.openingHook && (
                <p className="font-medium text-indigo-300">{currentSlide.speakerNotes.openingHook}</p>
              )}
              {currentSlide.speakerNotes.talkingPoints.length > 0 ? (
                <ul className="space-y-1">
                  {currentSlide.speakerNotes.talkingPoints.map((pt, i) => (
                    <li key={i}>• {pt}</li>
                  ))}
                </ul>
              ) : (
                <p className="opacity-65">{t.pitch.noNotes}</p>
              )}
              {currentSlide.speakerNotes.overflowText && (
                <div className="border-t border-white/10 pt-2 text-[11px] opacity-80 whitespace-pre-wrap">
                  {currentSlide.speakerNotes.overflowText}
                </div>
              )}
            </div>
          </div>
        )}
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
      role="dialog"
      aria-modal="true"
      aria-label={t.toolbar.pitchTitle}
      tabIndex={-1}
      className={`lm-editor-theme fixed inset-0 z-50 flex flex-col overflow-hidden outline-none ${shellBg}`}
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
          <div className={`flex items-center rounded-full border p-0.5 ${isDark ? "border-white/10 bg-white/5" : "border-slate-200 bg-slate-100"}`}>
            <button
              type="button"
              onClick={() => setMode("setup")}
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
        <div ref={menusRef} className="flex flex-wrap items-center gap-1.5">
          {mode === "studio" && currentSlide && (
            <>
              {/* Theme Switcher */}
              <div className="relative">
                <button
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={themeMenuOpen}
                  aria-label={t.pitch.themeLabel}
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

              {/* Compatible Archetype Switcher */}
              {!readOnly && compatibleArchetypes.length > 1 && (
                <div className="relative">
                  <button
                    type="button"
                    aria-haspopup="menu"
                    aria-expanded={archetypeMenuOpen}
                    aria-label={t.pitch.archetypeLabel}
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
                      className={`absolute right-0 top-9 z-50 w-48 rounded-xl border p-1.5 shadow-xl ${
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
                    </div>
                  )}
                </div>
              )}

              {/* Toggle Source Badges */}
              <button
                type="button"
                onClick={() => setShowBadges((v) => !v)}
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 transition ${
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
                  className="inline-flex items-center gap-1 rounded-full border border-current/15 px-2.5 py-1 hover:bg-black/5 dark:hover:bg-white/10"
                >
                  <GitBranch className="h-3.5 w-3.5" />
                  <span className="hidden xl:inline">{t.pitch.syncMindmapBtn}</span>
                </button>
              )}

              {/* Per-Slide AI Refine Menu */}
              {hasAi && (
                <div className="relative">
                  <button
                    type="button"
                    aria-haspopup="menu"
                    aria-expanded={aiMenuOpen}
                    disabled={slideOpLoading || deckStreaming}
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
                      {staleness[currentSlide.slideId] && staleness[currentSlide.slideId] !== "fresh" && (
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
            disabled={exportStatus === "exporting"}
            onClick={handleRequestPptxExport}
            className="inline-flex items-center gap-1 rounded-full border border-current/15 px-3 py-1 font-medium hover:bg-black/5 disabled:cursor-wait disabled:opacity-50 dark:hover:bg-white/10"
          >
            <Download className="h-3.5 w-3.5" />
            {t.pitch.exportPptx}
          </button>

          {/* Present Button */}
          <button
            type="button"
            onClick={() => setMode("present")}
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
      {writeBackNotice && (
        <p role="status" className="bg-emerald-500/10 px-5 py-1 text-xs text-emerald-600 dark:text-emerald-300">
          {writeBackNotice}
        </p>
      )}
      {aiError && mode === "studio" && (
        <p role="alert" className="bg-red-500/10 px-5 py-1 text-xs text-red-600 dark:text-red-300">
          {aiError}
        </p>
      )}

      {/* Main Content Area */}
      {mode === "setup" ? (
        <div className="min-h-0 flex-1 overflow-hidden">
          <StoryboardPanel
            digest={digest}
            intent={intent}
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
                      title={t.pitch.resetSmart}
                      className="rounded p-1 opacity-70 hover:bg-black/10 hover:opacity-100 dark:hover:bg-white/10"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={handleAddSlide}
                      title={t.pitch.addSlide}
                      className="inline-flex items-center gap-0.5 rounded-md bg-indigo-600 px-2 py-0.5 text-[10.5px] font-semibold text-white hover:bg-indigo-500"
                    >
                      <Plus className="h-3 w-3" /> {t.pitch.addSlide}
                    </button>
                  </div>
                )}
              </div>

              <div className="flex-1 space-y-2 overflow-y-auto p-2.5">
                <DndContext
                  sensors={sensors}
                  collisionDetection={closestCenter}
                  onDragEnd={handleThumbDragEnd}
                >
                  <SortableContext
                    items={slides.map((s) => s.slideId)}
                    strategy={verticalListSortingStrategy}
                  >
                    {slides.map((s, idx) => (
                      <SortableThumbItem
                        key={s.slideId}
                        doc={doc}
                        sheetId={sheet.id}
                        slide={s}
                        theme={activeTheme}
                        index={idx}
                        total={slides.length}
                        selected={idx === safeSlideIdx}
                        staleStatus={staleness[s.slideId] ?? "fresh"}
                        locale={locale}
                        readOnly={readOnly}
                        isDark={isDark}
                        staleLabels={{
                          updated: t.pitch.staleUpdated,
                          deleted: t.pitch.staleDeleted,
                        }}
                        actionLabels={{
                          drag: t.pitch.dragSlide,
                          duplicate: t.pitch.duplicateSlide,
                          del: t.pitch.deleteSlide,
                        }}
                        onSelect={() => {
                          setSlideIdx(idx);
                          if (typeof window !== "undefined" && window.innerWidth < 768) {
                            setRailOpen(false);
                          }
                        }}
                        onDuplicate={() => handleDuplicateSlide(idx)}
                        onDelete={() => handleDeleteSlide(idx)}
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
              staleness[currentSlide.slideId] &&
              staleness[currentSlide.slideId] !== "fresh" && (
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
            {pendingSlideProposal && currentSlide?.slideId === pendingSlideProposal.slideId && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-indigo-500/30 bg-indigo-500/12 px-4 py-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 font-bold text-indigo-600 dark:text-indigo-300">
                    <Sparkles className="h-3.5 w-3.5" />
                    {t.pitch.diffPreviewHeading}: {t.pitch.slideOps[pendingSlideProposal.op] ?? pendingSlideProposal.op}
                  </span>
                  <div className={`inline-flex rounded-full border p-0.5 text-[11px] ${isDark ? "border-white/15 bg-black/30" : "border-indigo-200 bg-white"}`}>
                    <button
                      type="button"
                      onClick={() => setDiffViewMode("before")}
                      className={`rounded-full px-2.5 py-0.5 font-semibold ${
                        diffViewMode === "before" ? "bg-slate-600 text-white" : "opacity-70 hover:opacity-100"
                      }`}
                    >
                      {t.pitch.diffViewBefore}
                    </button>
                    <button
                      type="button"
                      onClick={() => setDiffViewMode("after")}
                      className={`rounded-full px-2.5 py-0.5 font-semibold ${
                        diffViewMode === "after" ? "bg-indigo-600 text-white" : "opacity-70 hover:opacity-100"
                      }`}
                    >
                      {t.pitch.diffViewAfter}
                    </button>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setPendingSlideProposal(null)}
                    className="rounded-full border border-current/20 px-3 py-1 font-semibold hover:bg-black/5 dark:hover:bg-white/10"
                  >
                    {t.pitch.diffDiscard}
                  </button>
                  <button
                    type="button"
                    onClick={handleAcceptSlideProposal}
                    className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-3.5 py-1 font-semibold text-white hover:bg-emerald-500"
                  >
                    <Check className="h-3.5 w-3.5" />
                    {t.pitch.diffAccept}
                  </button>
                </div>
              </div>
            )}

            <div className="relative min-h-0 flex-1 overflow-hidden">
              {currentSlide && (
                <SlideStage
                  doc={doc}
                  sheetId={sheet.id}
                  slide={
                    pendingSlideProposal && currentSlide.slideId === pendingSlideProposal.slideId
                      ? diffViewMode === "after"
                        ? pendingSlideProposal.after
                        : pendingSlideProposal.before
                      : currentSlide
                  }
                  theme={activeTheme}
                  slideIndex={safeSlideIdx}
                  totalSlides={slides.length}
                  locale={locale}
                  mode="studio"
                  showEpistemicBadges={showBadges}
                  readOnly={readOnly || Boolean(pendingSlideProposal)}
                  onPatchSlide={handlePatchCurrentSlide}
                  onJumpToTopic={onJumpToTopic ? handleJump : undefined}
                  onResearchGap={hasAi ? (tr) => void handleTriggerGapResearch(tr) : undefined}
                />
              )}

              {/* Opt-In Web Gap Research Result Popover */}
              {gapResearch && (
                <div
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
                      onClick={() => setGapResearch(null)}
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
                      {!gapResearch.result.usedWebSearch && (
                        <div className="rounded-lg bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-600 dark:text-amber-300">
                          {gapResearch.result.degradedReason || t.pitch.gapDegradedNotice}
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
                            gapResearch.trigger.applyToSlide(gapResearch.result!.candidateText);
                            setGapResearch(null);
                          }}
                          className="inline-flex items-center gap-1 rounded-full bg-indigo-600 px-3 py-1 font-semibold text-white hover:bg-indigo-500"
                        >
                          <Check className="h-3 w-3" />
                          {t.pitch.gapApplyToSlide}
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              )}

              {/* Atomic Slide -> Mindmap Write-Back Review Popover */}
              {writeBackOpen && (
                <div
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
                      onClick={() => setWriteBackOpen(false)}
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
                          onClick={() => setWriteBackOpen(false)}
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
              className={`shrink-0 border-t ${
                isDark ? "border-white/10 bg-[#0f131d]" : "border-slate-200 bg-white"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-1.5 text-xs">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setDrawerOpen((v) => !v)}
                    className="inline-flex items-center gap-1 font-semibold hover:text-indigo-500"
                  >
                    {drawerOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
                    <FileText className="h-3.5 w-3.5" />
                    {t.pitch.notesTab}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDrawerTab("qa");
                      setDrawerOpen(true);
                    }}
                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                      drawerOpen && drawerTab === "qa"
                        ? "bg-indigo-500/15 text-indigo-500"
                        : "opacity-70 hover:opacity-100"
                    }`}
                  >
                    <MessageSquareText className="h-3 w-3" />
                    {t.pitch.qaTab} ({resolvedDeck.qaBrief?.length ?? 0})
                  </button>
                  {onJumpToTopic && currentSlide && currentSlide.sourceTopicIds[0] && (
                    <button
                      type="button"
                      onClick={() => handleJump(currentSlide.sourceTopicIds[0])}
                      className="inline-flex items-center gap-1 rounded-full border border-current/15 px-2.5 py-0.5 text-[11px] font-medium hover:bg-black/5 dark:hover:bg-white/10"
                    >
                      <ExternalLink className="h-3 w-3" />
                      {t.pitch.jumpToTopic}
                    </button>
                  )}
                  {hasAi && currentSlide && (
                    <button
                      type="button"
                      onClick={() => {
                        const researchedSlideId = currentSlide.slideId;
                        void handleTriggerGapResearch({
                          blockId: currentSlide.blocks[0]?.id ?? researchedSlideId,
                          gapPrompt:
                            currentSlide.speakerNotes.caveatsAndSources[0] ||
                            `${currentSlide.headline} ${currentSlide.subheadline ?? ""}`.trim(),
                          targetTopicId: currentSlide.sourceTopicIds[0],
                          applyToSlide: (candidateText) => {
                            const latestSlide = latestDeckRef.current.slides.find(
                              (s) => s.slideId === researchedSlideId,
                            );
                            if (!latestSlide) return;
                            const updatedCaveats = [
                              ...latestSlide.speakerNotes.caveatsAndSources,
                              candidateText.slice(0, 280),
                            ].slice(0, 10);
                            handlePatchCurrentSlide(
                              {
                                speakerNotes: {
                                  ...latestSlide.speakerNotes,
                                  caveatsAndSources: updatedCaveats,
                                },
                              },
                              { slideId: researchedSlideId },
                            );
                          },
                        });
                      }}
                      className="inline-flex items-center gap-1 rounded-full border border-indigo-400/35 px-2.5 py-0.5 text-[11px] font-medium text-indigo-500 hover:bg-indigo-500/10"
                    >
                      <Globe className="h-3 w-3" />
                      {t.pitch.researchGapBtn}
                    </button>
                  )}
                </div>

                {/* Prev / Next + Present shortcut */}
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={safeSlideIdx === 0}
                    aria-label={t.pitch.prevSlide}
                    onClick={() => setSlideIdx((i) => Math.max(0, i - 1))}
                    className="rounded-full p-1 hover:bg-black/10 disabled:opacity-30 dark:hover:bg-white/10"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <span className="font-mono text-[11px] opacity-75">
                    {safeSlideIdx + 1} / {slides.length}
                  </span>
                  <button
                    type="button"
                    disabled={safeSlideIdx >= slides.length - 1}
                    aria-label={t.pitch.nextSlide}
                    onClick={() => setSlideIdx((i) => Math.min(slides.length - 1, i + 1))}
                    className="rounded-full p-1 hover:bg-black/10 disabled:opacity-30 dark:hover:bg-white/10"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setMode("present")}
                    aria-label={t.pitch.modePresent}
                    title={t.pitch.modePresent}
                    className="ml-1 rounded-full p-1 opacity-75 hover:bg-black/10 hover:opacity-100 dark:hover:bg-white/10"
                  >
                    <Maximize2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {drawerOpen && currentSlide && (
                <div className="max-h-52 overflow-y-auto border-t border-current/10 px-4 py-3 text-xs">
                  {drawerTab === "notes" ? (
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      <div className="space-y-2">
                        <div>
                          <label className="mb-1 block text-[10.5px] font-bold uppercase opacity-60">
                            {t.pitch.openingHookLabel}
                          </label>
                          <input
                            type="text"
                            maxLength={400}
                            disabled={readOnly}
                            value={openingHookDraft}
                            onFocus={() => {
                              setOpeningHookFocused(true);
                              openingHookCoalesceRef.current = `pitch-hook:${currentSlide.slideId}:${Date.now()}`;
                            }}
                            onChange={(e) => {
                              const nextVal = e.target.value;
                              setOpeningHookDraft(nextVal);
                              if (openingHookTimerRef.current) clearTimeout(openingHookTimerRef.current);
                              const slideSnapshot = currentSlide;
                              openingHookTimerRef.current = setTimeout(() => {
                                openingHookTimerRef.current = null;
                                commitOpeningHook(nextVal, slideSnapshot);
                              }, 450);
                            }}
                            onBlur={() => {
                              setOpeningHookFocused(false);
                              if (openingHookTimerRef.current) {
                                clearTimeout(openingHookTimerRef.current);
                                openingHookTimerRef.current = null;
                              }
                              commitOpeningHook(openingHookDraft, currentSlide);
                              openingHookCoalesceRef.current = null;
                            }}
                            className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none focus:border-indigo-500 ${
                              isDark
                                ? "border-white/10 bg-slate-900/70 text-white"
                                : "border-slate-200 bg-slate-50 text-slate-900"
                            }`}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[10.5px] font-bold uppercase opacity-60">
                            {t.pitch.talkingPointsLabel}
                          </label>
                          <textarea
                            rows={3}
                            disabled={readOnly}
                            value={notesDraft}
                            onFocus={() => setNotesFocused(true)}
                            onChange={(e) => setNotesDraft(e.target.value)}
                            onBlur={() => {
                              setNotesFocused(false);
                              const nextPoints = notesDraft
                                .split("\n")
                                .map((line) => line.trim().slice(0, 280))
                                .filter(Boolean)
                                .slice(0, 10);
                              setNotesDraft(nextPoints.join("\n"));
                              if (nextPoints.join("\n") !== currentTalkingPointsJoined) {
                                handlePatchCurrentSlide({
                                  speakerNotes: {
                                    ...currentSlide.speakerNotes,
                                    talkingPoints: nextPoints,
                                  },
                                });
                              }
                            }}
                            className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none focus:border-indigo-500 ${
                              isDark
                                ? "border-white/10 bg-slate-900/70 text-white"
                                : "border-slate-200 bg-slate-50 text-slate-900"
                            }`}
                          />
                        </div>
                      </div>
                      <div className="space-y-2">
                        {currentSlide.speakerNotes.overflowText && (
                          <div>
                            <div className="mb-1 text-[10.5px] font-bold uppercase opacity-60">
                              {t.pitch.overflowLabel}
                            </div>
                            <div
                              className={`rounded-lg border p-2 text-[11px] whitespace-pre-wrap opacity-85 ${
                                isDark ? "border-white/10 bg-white/5" : "border-slate-200 bg-slate-50"
                              }`}
                            >
                              {currentSlide.speakerNotes.overflowText}
                            </div>
                          </div>
                        )}
                        {currentSlide.speakerNotes.caveatsAndSources.length > 0 && (
                          <div>
                            <div className="mb-1 text-[10.5px] font-bold uppercase opacity-60">
                              {t.pitch.caveatsLabel}
                            </div>
                            <ul className="space-y-1 text-[11px] opacity-80">
                              {currentSlide.speakerNotes.caveatsAndSources.map((src, i) => (
                                <li key={i} className="flex items-start gap-1">
                                  <ListChecks className="mt-0.5 h-3 w-3 shrink-0 opacity-60" />
                                  <span>{src}</span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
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
    </div>
  );
};
