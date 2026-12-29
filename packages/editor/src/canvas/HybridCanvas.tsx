import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { useGesture } from "@use-gesture/react";
import { ArrowLeft, BoxSelect, Eraser, Link2, Palette, Sparkles, SquareDashedBottom, X } from "lucide-react";
import {
  collectAllTopics,
  createTopic,
  findTopicLocation,
  generateId,
  applyThemePatch,
  getThemePalette,
  hex8ToCss,
  richTextToPlainText,
  updateRichTextPlainText,
  type BranchDragOffset,
  type LayoutBox,
  type MindmapLayoutResult,
  type MindmapTopic,
  type PeerPresence,
  type RichTextDoc,
} from "@loomind/core";
import { findAncestorTopicIds } from "../chrome/find-replace.js";
import { useCanvasViewport, useMindmapStore, useMindmapStoreApi } from "../context.js";
import { useEditorI18n } from "../i18n.js";
import { buildSelectionAnnouncement } from "./a11y.js";
import { canvasBackground } from "./canvas-background.js";
import {
  buildTakenTopicIds,
  cloneTopicWithFreshIds,
  deserializeClipboardPayload,
  getInternalTopicClipboard,
  LOOMIND_CLIPBOARD_MIME,
  serializeTopicsForClipboard,
  setInternalTopicClipboard,
} from "./clipboard.js";
import { computePanToRevealNode, findNextTopicByArrow, type ArrowDirection } from "./navigation.js";
import { positionDrop, resolveDropTarget, type DropTargetResolution } from "./drop-target.js";
import { findExistingInlineAssetBySha256, processImageFileForTopic } from "./image-utils.js";
import { insertAndEditTopic } from "./insert-topic.js";
import { NodeLayer } from "./NodeLayer.js";
import { applyRelationshipControlPreview, type RelationshipControlPreview } from "./relationship-preview.js";
import { SpatialDiffBar, SpatialDiffLayer } from "./SpatialDiffLayer.js";
import { SvgLayer } from "./SvgLayer.js";
import type { AiProposalItem, NodeAiActionKind } from "@loomind/ai";
import { preloadTopicEditor } from "./TopicCard.js";
import { TopicQuickPill } from "./TopicQuickPill.js";
import { BoundaryEditPopover, RelationshipEditPopover } from "./DecorationEditPopover.js";
import {
  getMultiSelectRecolorSwatches,
  pickFocusTopicAfterDelete,
  restoreTopicDomFocus,
  shouldAutoFitStreamingBounds,
} from "./craft-helpers.js";
import {
  applyWheelGesture,
  computeFitCameraForBounds,
  computePinchCameraStep,
  resetZoomCentered,
  sanitizeCamera,
  stepZoomCamera,
  type TouchPinchSample,
} from "./viewport-camera.js";

const CANVAS_DOCK_INSET = 76;

interface MarqueeState {
  startX: number;
  startY: number;
  curX: number;
  curY: number;
}

export interface ExternalCameraTarget {
  x: number;
  y: number;
  scale: number;
  nonce: number;
}

export interface HybridCanvasProps {
  appearance?: "dark" | "light";
  editorRootRef: React.RefObject<HTMLDivElement | null>;
  viewportRef?: React.RefObject<HTMLDivElement | null>;
  layout: MindmapLayoutResult;
  getDragLayout: (offset: BranchDragOffset) => MindmapLayoutResult;
  readOnly?: boolean;
  remotePeers?: PeerPresence[];
  searchMatchedIds?: ReadonlySet<string>;
  activeSearchMatchId?: string | null;
  pendingProposals?: AiProposalItem[];
  onAcceptProposal?: (proposalId: string, selectedIndices?: number[]) => void;
  onRejectProposal?: (proposalId: string) => void;
  onAcceptAllProposals?: () => void;
  onRejectAllProposals?: () => void;
  aiStreaming?: { active: boolean; mode: "full" | "branch" | null };
  connectSourceId?: string | null;
  onCompleteConnectRelationship?: (targetTopicId: string) => void;
  onCancelConnectRelationship?: () => void;
  onFocusTopic?: (topicId: string) => void;
  onOpenEvidence?: (topicId: string) => void;
  onPlayVideo?: (video: { videoId: string; startSeconds: number; title?: string; topicId?: string }, opener?: HTMLElement | null) => void;
  onOpenNote?: (topicId: string) => void;
  onOpenArtwork?: (topicId: string) => void;
  onRunTopicAiAction?: (topicId: string, action: NodeAiActionKind) => void;
  onNavigateCrossMapHref?: (mapId: string, topicId: string) => void;
  onOpenContextMenu?: (topicId: string, pos: { x: number; y: number }) => void;
  onOpenAi?: () => void;
  onViewportChange?: (viewport: { x: number; y: number; scale: number }) => void;
  externalCameraTarget?: ExternalCameraTarget | null;
}

function isButtonOrLink(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest("button, [role='button'], a[href]"));
}

export function acceptsCanvasInput(editor: HTMLElement | null): boolean {
  const focused = document.activeElement as HTMLElement | null;
  const outlineRow = focused?.closest("[data-outline-topic-id]");
  if (outlineRow && (focused !== outlineRow || outlineRow.getAttribute("aria-selected") !== "true")) return false;
  if (!focused || focused === document.body || focused === document.documentElement) {
    if (!editor) return false;
    // Allow body-level canvas shortcuts ONLY when there is a single mounted MindmapEditor
    // and no open modal dialog outside this editor, preventing multi-instance hijacking.
    const allEditors = document.querySelectorAll("[data-loomind-editor-root]");
    if (allEditors.length > 1) return false;
    return true;
  }
  return Boolean(editor?.contains(focused) && !focused.closest("input, textarea, select, [role='tablist']") && !focused.isContentEditable);
}

export const HybridCanvas: React.FC<HybridCanvasProps> = React.memo(({
  layout,
  getDragLayout,
  editorRootRef,
  viewportRef,
  appearance,
  readOnly = false,
  remotePeers,
  searchMatchedIds,
  activeSearchMatchId,
  pendingProposals,
  onAcceptProposal,
  onRejectProposal,
  onAcceptAllProposals,
  onRejectAllProposals,
  aiStreaming,
  connectSourceId,
  onCompleteConnectRelationship,
  onCancelConnectRelationship,
  onFocusTopic,
  onOpenEvidence,
  onPlayVideo,
  onOpenNote,
  onOpenArtwork,
  onRunTopicAiAction,
  onNavigateCrossMapHref,
  onOpenContextMenu,
  onOpenAi,
  onViewportChange,
  externalCameraTarget,
}) => {
  const localRef = useRef<HTMLDivElement>(null);
  const containerRef = viewportRef ?? localRef;
  const worldRef = useRef<HTMLDivElement>(null);
  const [viewportSize, setViewportSize] = useState(() => {
    const el = viewportRef?.current;
    if (el && el.clientWidth > 0 && el.clientHeight > 0) {
      return { width: el.clientWidth, height: el.clientHeight };
    }
    if (typeof window !== "undefined" && window.innerWidth > 0 && window.innerHeight > 0) {
      return { width: window.innerWidth, height: window.innerHeight };
    }
    return { width: 1280, height: 800 };
  });
  const [cameraReady, setCameraReady] = useState(false);
  const [initialEditChar, setInitialEditChar] = useState<string | undefined>(undefined);
  const [dragState, setDragState] = useState<(BranchDragOffset & DropTargetResolution) | null>(null);
  const cancelDragRef = useRef<(() => void) | null>(null);
  const cancelPointerOpRef = useRef<(() => void) | null>(null);
  const [relControlPreview, setRelControlPreview] = useState<RelationshipControlPreview | null>(null);
  // Zero-layout Drag Ghost Transform: keep `layout` reference stable during pointer drag so
  // LayoutEngine.place() runs only on drop and SvgLayer/NodeLayer cull caches stay 100% intact.
  const renderLayout = layout;
  const svgLayout = useMemo(
    () => applyRelationshipControlPreview(renderLayout, relControlPreview),
    [renderLayout, relControlPreview],
  );
  const [widthPreview, setWidthPreview] = useState<{ topicId: string; width: number } | null>(null);
  const [marquee, setMarquee] = useState<MarqueeState | null>(null);
  const centeredSheetRef = useRef<{ layout: string; theme: string } | null>(null);
  const { compactPreview, userMovedCameraRef } = useCanvasViewport();
  const pinchingRef = useRef(false);
  const pointerInteractingRef = useRef(false);
  const wheelTimerRef = useRef<number | undefined>(undefined);
  const appliedExternalNonceRef = useRef<number | null>(null);
  const onViewportChangeRef = useRef(onViewportChange);
  onViewportChangeRef.current = onViewportChange;
  // Keep getDragLayout referenced for API compatibility (zero per-frame calls during ghost drag)
  void getDragLayout;

  useEffect(() => () => {
    window.clearTimeout(wheelTimerRef.current);
  }, []);

  const preloadedEditorRef = useRef(false);
  const ensureTopicEditorPreloaded = useCallback(() => {
    if (readOnly || preloadedEditorRef.current) return;
    preloadedEditorRef.current = true;
    void preloadTopicEditor().catch(() => {
      preloadedEditorRef.current = false;
    });
  }, [readOnly]);

  useEffect(() => {
    if (readOnly || typeof window === "undefined") return;
    if (typeof window.requestIdleCallback === "function") {
      const idleId = window.requestIdleCallback(
        () => {
          ensureTopicEditorPreloaded();
        },
        { timeout: 1500 },
      );
      return () => {
        window.cancelIdleCallback?.(idleId);
      };
    }
    const timer = window.setTimeout(() => {
      ensureTopicEditorPreloaded();
    }, 180);
    return () => {
      window.clearTimeout(timer);
    };
  }, [readOnly, ensureTopicEditorPreloaded]);

  const storeApi = useMindmapStoreApi();
  const doc = useMindmapStore((s) => s.doc);
  const camera = useMindmapStore((s) => s.camera);
  const cameraRef = useRef(camera);
  cameraRef.current = camera;
  const setCamera = useMindmapStore((s) => s.setCamera);

  const isStreamingActive = Boolean(aiStreaming?.active);
  const isStreamingRef = useRef(isStreamingActive);
  isStreamingRef.current = isStreamingActive;

  const setInteractingDom = useCallback((active: boolean) => {
    pointerInteractingRef.current = active;
    containerRef.current?.classList.toggle("is-interacting", active || isStreamingRef.current);
  }, [containerRef]);

  useEffect(() => {
    containerRef.current?.classList.toggle("is-interacting", pointerInteractingRef.current || isStreamingActive);
    containerRef.current?.classList.toggle("is-streaming", isStreamingActive);
  }, [containerRef, isStreamingActive]);

  const applyTransformDom = useCallback((c: { x: number; y: number; scale: number }) => {
    const safe = sanitizeCamera(c, cameraRef.current);
    cameraRef.current = safe;
    if (worldRef.current) {
      const tx = Math.round(safe.x * 100) / 100;
      const ty = Math.round(safe.y * 100) / 100;
      const sc = Math.round(safe.scale * 10000) / 10000;
      worldRef.current.style.transform = `translate(${tx}px, ${ty}px) scale(${sc})`;
    }
  }, []);

  // Notify collaboration listeners whenever the committed store camera changes.
  // Skip the echo tick right after applying an externalCameraTarget to prevent follow-mode ping-pong loops.
  const suppressViewportBroadcastRef = useRef(false);
  useEffect(() => {
    if (!cameraReady) return;
    if (suppressViewportBroadcastRef.current) {
      suppressViewportBroadcastRef.current = false;
      return;
    }
    onViewportChangeRef.current?.({ x: camera.x, y: camera.y, scale: camera.scale });
  }, [cameraReady, camera.x, camera.y, camera.scale]);

  // Apply external camera targets (e.g., multiplayer Follow Mode / Presenter Spotlight) when nonce changes.
  useEffect(() => {
    if (!externalCameraTarget) return;
    if (appliedExternalNonceRef.current === externalCameraTarget.nonce) return;
    appliedExternalNonceRef.current = externalCameraTarget.nonce;
    const next = sanitizeCamera(
      {
        x: externalCameraTarget.x,
        y: externalCameraTarget.y,
        scale: externalCameraTarget.scale,
      },
      cameraRef.current,
    );
    const changed =
      next.x !== cameraRef.current.x ||
      next.y !== cameraRef.current.y ||
      next.scale !== cameraRef.current.scale;
    userMovedCameraRef.current = true;
    cameraRef.current = next;
    applyTransformDom(next);
    if (changed) {
      suppressViewportBroadcastRef.current = true;
      setCamera(next);
    }
  }, [externalCameraTarget, applyTransformDom, setCamera, userMovedCameraRef]);
  const selectedTopicIds = useMindmapStore((s) => s.selectedTopicIds);
  const selectedRelationshipId = useMindmapStore((s) => s.selectedRelationshipId);
  const selectedBoundaryId = useMindmapStore((s) => s.selectedBoundaryId);
  const editingTopicId = useMindmapStore((s) => s.editingTopicId);
  const zenMode = useMindmapStore((s) => s.zenMode);
  const drillRootId = useMindmapStore((s) => s.drillRootId);
  const pitchMode = useMindmapStore((s) => s.pitchMode);
  const dispatch = useMindmapStore((s) => s.dispatch);
  const reportRejection = useMindmapStore((s) => s.reportRejection);
  const undo = useMindmapStore((s) => s.undo);
  const redo = useMindmapStore((s) => s.redo);
  const selectTopics = useMindmapStore((s) => s.selectTopics);
  const selectRelationship = useMindmapStore((s) => s.selectRelationship);
  const selectBoundary = useMindmapStore((s) => s.selectBoundary);
  const setEditingTopicId = useMindmapStore((s) => s.setEditingTopicId);
  const setDrillRootId = useMindmapStore((s) => s.setDrillRootId);
  const { t } = useEditorI18n();

  const sheet = useMemo(
    () => doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0],
    [doc],
  );
  const topicMap = useMemo(() => collectAllTopics(sheet), [sheet]);
  const selectedSet = useMemo(() => new Set(selectedTopicIds), [selectedTopicIds]);
  const pendingArrowFocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    const targetId = pendingArrowFocus.current;
    if (!targetId) return;
    pendingArrowFocus.current = null;
    if (!editingTopicId && selectedTopicIds[0] === targetId) restoreTopicDomFocus(containerRef.current, targetId);
  }, [containerRef, editingTopicId, selectedTopicIds]);

  const deletedSet = useMemo(() => new Set(doc.deletedIds), [doc.deletedIds]);
  const sceneRef = useRef({
    compactPreview,
    doc,
    sheet,
    layout,
    topicMap,
    selectedTopicIds,
    selectedSet,
    deletedSet,
    viewportSize,
  });
  sceneRef.current = {
    compactPreview,
    doc,
    sheet,
    layout,
    topicMap,
    selectedTopicIds,
    selectedSet,
    deletedSet,
    viewportSize,
  };
  useEffect(() => () => {
    cancelDragRef.current?.();
    cancelPointerOpRef.current?.();
  }, [sheet.id, drillRootId, readOnly]);
  const theme = useMemo(() => applyThemePatch(doc.theme, sheet.theme), [doc.theme, sheet.theme]);
  const palette = useMemo(() => getThemePalette(theme, appearance), [theme, appearance]);
  const workspaceCanvas = palette.id === "workspace" && !!appearance && !theme.canvasColor;

  const computeFitCamera = useCallback(
    (vw: number, vh: number) => {
      // Reserve breathing room for the bottom floating CanvasDock so tall maps never clip beneath it.
      const bottomDockInset = readOnly ? 24 : CANVAS_DOCK_INSET;
      const usableH = compactPreview ? vh : Math.max(180, vh - bottomDockInset);
      const fitted = computeFitCameraForBounds(layout.bounds, vw, usableH, {
        pad: 88,
        minScale: vw < 768 ? undefined : 0.35,
        maxScale: workspaceCanvas ? 1 : 1.6,
      });
      return fitted;
    },
    [layout.bounds, workspaceCanvas, readOnly, compactPreview],
  );

  const computeFitCameraRef = useRef(computeFitCamera);
  computeFitCameraRef.current = computeFitCamera;

  // Measure viewport container & keep auto-fitted on actual container resize (not layout.bounds edits)
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let wasPreview = sceneRef.current.compactPreview;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect || rect.width <= 0 || rect.height <= 0) return;
      const w = Math.round(rect.width);
      const h = Math.round(rect.height);
      const { viewportSize: current, compactPreview: preview } = sceneRef.current;
      const resizingPreview = preview || wasPreview;
      wasPreview = preview;
      if (w === Math.round(current.width) && h === Math.round(current.height)) return;
      setViewportSize({ width: w, height: h });
      if (userMovedCameraRef.current && !resizingPreview) return;
      const next = userMovedCameraRef.current
        ? {
            ...cameraRef.current,
            x: cameraRef.current.x + (w - current.width) / 2,
            y: cameraRef.current.y + (h - current.height) / 2,
          }
        : computeFitCameraRef.current(w, h);
      applyTransformDom(next);
      setCamera(next);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [containerRef, applyTransformDom, setCamera, userMovedCameraRef]);

  // Synchronous pre-paint auto-fit on initial mount or sheet/structure/spacing change (zero jump!)
  const layoutKey = `${sheet.id}:${sheet.structure}:${sheet.spacing}:${drillRootId ?? ""}`;
  const themeGeometry = `${theme.skeletonId}:${theme.showIllustrations !== false}`;
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const previous = centeredSheetRef.current;
    centeredSheetRef.current = { layout: layoutKey, theme: themeGeometry };
    if (cameraReady && previous?.layout === layoutKey && (previous.theme === themeGeometry || userMovedCameraRef.current)) return;
    userMovedCameraRef.current = false;
    setViewportSize((prev) =>
      prev.width === rect.width && prev.height === rect.height
        ? prev
        : { width: rect.width, height: rect.height },
    );
    const next = computeFitCamera(rect.width, rect.height);
    cameraRef.current = next;
    applyTransformDom(next);
    setCamera(next);
    if (!cameraReady) setCameraReady(true);
  }, [containerRef, layoutKey, themeGeometry, cameraReady, computeFitCamera, setCamera, applyTransformDom, userMovedCameraRef]);

  const dockInset = compactPreview || zenMode || selectedTopicIds.length > 1 ? 0 : CANVAS_DOCK_INSET;
  useLayoutEffect(() => {
    if (!cameraReady || readOnly || !editingTopicId) return;
    const node = sceneRef.current.layout.nodes.get(editingTopicId);
    if (!node) return;
    const pan = computePanToRevealNode(node, cameraRef.current, {
      width: viewportSize.width,
      height: viewportSize.height - dockInset,
    }, 8);
    if (!pan) return;
    const next = { ...cameraRef.current, ...pan };
    userMovedCameraRef.current = true;
    applyTransformDom(next);
    setCamera(next);
  }, [editingTopicId, cameraReady, readOnly, viewportSize, dockInset, applyTransformDom, setCamera, userMovedCameraRef]);

  // Streaming Auto-Fit: smoothly track growing mindmaps during AI generation while user hasn't manually moved camera
  const prevStreamBoundsRef = useRef<LayoutBox | null>(null);
  const lastAutoFitAtRef = useRef(0);
  const autoFitTimerRef = useRef<number | undefined>(undefined);
  const prevNodeIdsRef = useRef<Set<string>>(new Set());
  const wasFullStreamingRef = useRef(false);

  useEffect(() => {
    if (aiStreaming?.active && aiStreaming.mode === "full" && !wasFullStreamingRef.current) {
      // Starting a full-map stream resets manual camera lock so the user immediately sees the map grow
      userMovedCameraRef.current = false;
      prevStreamBoundsRef.current = null;
      wasFullStreamingRef.current = true;
    } else if (!aiStreaming?.active && wasFullStreamingRef.current) {
      // Final settle fit once streaming completes so last nodes & decorations fit cleanly above the dock
      wasFullStreamingRef.current = false;
      window.clearTimeout(autoFitTimerRef.current);
      if (!userMovedCameraRef.current) {
        const vw = viewportSize.width || containerRef.current?.clientWidth || 0;
        const vh = viewportSize.height || containerRef.current?.clientHeight || 0;
        if (vw > 0 && vh > 0) {
          const next = computeFitCamera(vw, vh);
          prevStreamBoundsRef.current = layout.bounds;
          cameraRef.current = next;
          applyTransformDom(next);
          setCamera(next);
        }
      }
    }
  }, [aiStreaming?.active, aiStreaming?.mode, viewportSize, containerRef, computeFitCamera, layout.bounds, applyTransformDom, setCamera, userMovedCameraRef]);

  useEffect(() => () => {
    window.clearTimeout(autoFitTimerRef.current);
  }, []);

  useEffect(() => {
    const isStreaming = Boolean(aiStreaming?.active);
    if (!isStreaming) {
      prevStreamBoundsRef.current = layout.bounds;
      prevNodeIdsRef.current = new Set(layout.nodes.keys());
      return;
    }

    if (aiStreaming?.mode === "full") {
      if (
        !shouldAutoFitStreamingBounds({
          isStreaming: true,
          userMovedCamera: userMovedCameraRef.current,
          prevBounds: prevStreamBoundsRef.current,
          nextBounds: layout.bounds,
          viewport: viewportSize,
        })
      ) {
        return;
      }

      const runFit = () => {
        if (userMovedCameraRef.current) return;
        const vw = viewportSize.width || containerRef.current?.clientWidth || 0;
        const vh = viewportSize.height || containerRef.current?.clientHeight || 0;
        if (vw <= 0 || vh <= 0) return;
        const next = computeFitCamera(vw, vh);
        prevStreamBoundsRef.current = layout.bounds;
        lastAutoFitAtRef.current = Date.now();
        cameraRef.current = next;
        applyTransformDom(next);
        setCamera(next);
      };

      const elapsed = Date.now() - lastAutoFitAtRef.current;
      window.clearTimeout(autoFitTimerRef.current);
      if (elapsed >= 160) {
        runFit();
      } else {
        autoFitTimerRef.current = window.setTimeout(runFit, 160 - elapsed);
      }
    } else if (aiStreaming?.mode === "branch" && !userMovedCameraRef.current) {
      // Gently pan to reveal newly added child branches without jarring zoom jumps
      let firstNewNode = null;
      for (const [id, node] of layout.nodes) {
        if (!prevNodeIdsRef.current.has(id)) {
          firstNewNode = node;
          break;
        }
      }
      prevNodeIdsRef.current = new Set(layout.nodes.keys());
      if (firstNewNode) {
        const pan = computePanToRevealNode(firstNewNode, cameraRef.current, viewportSize);
        if (pan) {
          const nextCam = { ...cameraRef.current, ...pan };
          cameraRef.current = nextCam;
          applyTransformDom(nextCam);
          setCamera(nextCam);
        }
      }
    }
  }, [aiStreaming, layout, viewportSize, containerRef, computeFitCamera, applyTransformDom, setCamera, userMovedCameraRef]);

  const screenToWorld = useCallback(
    (clientX: number, clientY: number) => {
      const origin = worldRef.current!.getBoundingClientRect();
      const scale = cameraRef.current.scale;
      return {
        x: (clientX - origin.left) / scale,
        y: (clientY - origin.top) / scale,
      };
    },
    [],
  );

  // Dedicated native 2-finger Touch Pinch-Zoom + Safari Gesture lock:
  // Prevents mobile browsers (iOS Safari / Android Chrome) from hijacking pinch into
  // whole-page visual-viewport zoom, keeps camera & RBush culling synced, and always
  // recovers cleanly on touchend/touchcancel.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    let activePinch: TouchPinchSample | null = null;
    let lastCommitAt = 0;

    const readTouchSample = (touches: TouchList): TouchPinchSample | null => {
      if (touches.length < 2) return null;
      const rect = el.getBoundingClientRect();
      const t0 = touches[0];
      const t1 = touches[1];
      const x0 = t0.clientX - rect.left;
      const y0 = t0.clientY - rect.top;
      const x1 = t1.clientX - rect.left;
      const y1 = t1.clientY - rect.top;
      return {
        distance: Math.hypot(x1 - x0, y1 - y0),
        cx: (x0 + x1) / 2,
        cy: (y0 + y1) / 2,
      };
    };

    const endPinch = () => {
      if (!pinchingRef.current && !activePinch) return;
      activePinch = null;
      pinchingRef.current = false;
      setInteractingDom(false);
      const finalCam = sanitizeCamera(cameraRef.current);
      applyTransformDom(finalCam);
      setCamera(finalCam);
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length >= 2) {
        e.preventDefault();
        const sample = readTouchSample(e.touches);
        if (sample) {
          activePinch = sample;
          pinchingRef.current = true;
          userMovedCameraRef.current = true;
          setInteractingDom(true);
        }
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length >= 2) {
        e.preventDefault();
        const sample = readTouchSample(e.touches);
        if (!sample) return;
        if (!activePinch) {
          activePinch = sample;
          pinchingRef.current = true;
          userMovedCameraRef.current = true;
          setInteractingDom(true);
          return;
        }
        const next = computePinchCameraStep(cameraRef.current, activePinch, sample);
        activePinch = sample;
        applyTransformDom(next);

        // Periodically sync camera into React store so RBush culling stays fresh during large zoom-outs
        const now = performance.now();
        if (now - lastCommitAt >= 90) {
          lastCommitAt = now;
          setCamera(next);
        }
      } else if (pinchingRef.current) {
        endPinch();
      }
    };

    const onTouchEndOrCancel = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        endPinch();
      } else {
        activePinch = readTouchSample(e.touches);
      }
    };

    const preventGesture = (e: Event) => e.preventDefault();

    el.addEventListener("touchstart", onTouchStart, { passive: false });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", onTouchEndOrCancel, { passive: true });
    el.addEventListener("touchcancel", onTouchEndOrCancel, { passive: true });
    el.addEventListener("gesturestart", preventGesture, { passive: false });
    el.addEventListener("gesturechange", preventGesture, { passive: false });
    el.addEventListener("gestureend", preventGesture, { passive: false });
    return () => {
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEndOrCancel);
      el.removeEventListener("touchcancel", onTouchEndOrCancel);
      el.removeEventListener("gesturestart", preventGesture);
      el.removeEventListener("gesturechange", preventGesture);
      el.removeEventListener("gestureend", preventGesture);
      endPinch();
    };
  }, [containerRef, applyTransformDom, setCamera, setInteractingDom, userMovedCameraRef]);

  // Smooth Pan & Desktop Trackpad/Wheel Zoom via direct DOM transform
  useGesture(
    {
      onDrag: ({ delta: [dx, dy], event, first, last, touches, canceled }) => {
        if (pinchingRef.current || touches > 1) {
          if (last || canceled) setInteractingDom(false);
          return;
        }
        if ((event.target as HTMLElement)?.closest("[data-topic-id]")) return;
        const me = event as PointerEvent;
        if (me.shiftKey) return;
        if (first) {
          userMovedCameraRef.current = true;
          setInteractingDom(true);
        }
        const next = sanitizeCamera(
          {
            x: cameraRef.current.x + dx,
            y: cameraRef.current.y + dy,
            scale: cameraRef.current.scale,
          },
          cameraRef.current,
        );
        applyTransformDom(next);
        if (last || canceled) {
          setInteractingDom(false);
          setCamera(next);
        }
      },
      onWheel: ({ event }) => {
        event.preventDefault();
        userMovedCameraRef.current = true;
        setInteractingDom(true);
        const rect = containerRef.current?.getBoundingClientRect();
        const mx = event.clientX - (rect?.left ?? 0);
        const my = event.clientY - (rect?.top ?? 0);
        const next = applyWheelGesture(cameraRef.current, event, { x: mx, y: my });
        applyTransformDom(next);

        window.clearTimeout(wheelTimerRef.current);
        wheelTimerRef.current = window.setTimeout(() => {
          setInteractingDom(false);
          setCamera(cameraRef.current);
        }, 120);
      },
    },
    {
      target: containerRef,
      eventOptions: { passive: false },
      drag: { filterTaps: true },
    },
  );

  const handleStartDragTopic = useCallback(
    (topicId: string, e: React.PointerEvent) => {
      ensureTopicEditorPreloaded();
      const startSheet = sceneRef.current.sheet;
      if (readOnly || pinchingRef.current || topicId === startSheet.rootTopic.id) return;
      if (e.pointerType === "touch" && !e.isPrimary) return;
      const activePointerId = e.pointerId;
      const startX = e.clientX;
      const startY = e.clientY;
      const grab = screenToWorld(startX, startY);
      const loc = findTopicLocation(startSheet, topicId);
      if (!loc) return;
      cancelDragRef.current?.();
      const positionOnly = e.altKey || loc.isSummaryRoot;
      const dragThreshold = e.pointerType === "touch" ? 14 : 8;
      let active = false;
      let frame = 0;
      let latest: PointerEvent;
      const resolve = (ev: PointerEvent) => {
        const world = screenToWorld(ev.clientX, ev.clientY);
        const current = sceneRef.current;
        const target = positionOnly ? positionDrop : resolveDropTarget(current.sheet, current.layout, topicId, world);
        return { topicId, dx: world.x - grab.x, dy: world.y - grab.y, ...target };
      };

      const cleanup = () => {
        cancelDragRef.current = null;
        cancelAnimationFrame(frame);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
      };

      const cancel = () => {
        cleanup();
        if (active && !pinchingRef.current) setInteractingDom(false);
        setDragState(null);
      };
      const onCancel = (ev: PointerEvent) => {
        if (ev.pointerId === activePointerId) cancel();
      };

      const onMove = (ev: PointerEvent) => {
        if (pinchingRef.current) {
          cancel();
          return;
        }
        if (ev.pointerId !== activePointerId) return;
        const dist = Math.hypot(ev.clientX - startX, ev.clientY - startY);
        if (!active && dist < dragThreshold) return;
        if (!active) {
          active = true;
          setInteractingDom(true);
        }
        latest = ev;
        if (!frame) frame = requestAnimationFrame(() => {
          frame = 0;
          setDragState(resolve(latest));
        });
      };

      const onUp = (ev: PointerEvent) => {
        if (ev.pointerId !== activePointerId) return;
        cleanup();
        if (active && !pinchingRef.current) {
          setInteractingDom(false);
          const { dropTargetId, dropMode, dx, dy } = resolve(ev);
          const currentSheet = sceneRef.current.sheet;
          const command = { sheetId: currentSheet.id, topicId };
          if (!dropTargetId) {
            const rejection = dispatch({ ...command, type: "topic/moveBy", dx, dy });
            if (!rejection) userMovedCameraRef.current = true;
          } else if (dropMode === "child") {
            dispatch({ ...command, type: "topic/reparent", newParentId: dropTargetId });
          } else {
            const target = findTopicLocation(currentSheet, dropTargetId);
            const source = findTopicLocation(currentSheet, topicId);
            if (target?.parent && source) {
              const insertion = target.index + (dropMode === "after" ? 1 : 0);
              const index = insertion - (source.parent?.id === target.parent.id && source.index < insertion ? 1 : 0);
              dispatch({ ...command, type: "topic/reparent", newParentId: target.parent.id, index });
            }
          }
        }
        setDragState(null);
      };

      cancelDragRef.current = cancel;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
    },
    [readOnly, dispatch, screenToWorld, setInteractingDom, ensureTopicEditorPreloaded, userMovedCameraRef],
  );

  // Right-edge custom width drag (live preview without per-frame layout recompute)
  const handleStartResizeWidth = useCallback(
    (topicId: string, e: React.PointerEvent) => {
      if (readOnly) return;
      const { layout: curLayout, sheet: curSheet } = sceneRef.current;
      const node = curLayout.nodes.get(topicId);
      if (!node) return;
      cancelPointerOpRef.current?.();
      const activePointerId = e.pointerId;
      const startX = e.clientX;
      const startW = node.contentBox.width;
      const sheetId = curSheet.id;
      let latestW = startW;
      let frame = 0;
      setInteractingDom(true);

      const cleanup = () => {
        if (cancelPointerOpRef.current === cancel) cancelPointerOpRef.current = null;
        cancelAnimationFrame(frame);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
      };
      const cancel = () => {
        cleanup();
        setInteractingDom(false);
        setWidthPreview(null);
      };
      const onCancel = (ev: PointerEvent) => {
        if (ev.pointerId === activePointerId) cancel();
      };
      const onMove = (ev: PointerEvent) => {
        if (ev.pointerId !== activePointerId) return;
        latestW = Math.max(80, Math.min(640, startW + (ev.clientX - startX) / cameraRef.current.scale));
        if (!frame) {
          frame = requestAnimationFrame(() => {
            frame = 0;
            setWidthPreview({ topicId, width: latestW });
          });
        }
      };
      const onUp = (ev: PointerEvent) => {
        if (ev.pointerId !== activePointerId) return;
        cleanup();
        setInteractingDom(false);
        setWidthPreview(null);
        if (Math.abs(latestW - startW) >= 1) {
          dispatch({ type: "topic/setCustomWidth", sheetId, topicId, width: latestW });
        }
      };
      cancelPointerOpRef.current = cancel;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
    },
    [readOnly, dispatch, setInteractingDom],
  );

  // Relationship control handle drag (live SVG preview; commits once on pointerup)
  const handleStartDragControl = useCallback(
    (relId: string, handle: "c1" | "c2", e: React.PointerEvent<SVGCircleElement>) => {
      if (readOnly) return;
      const { sheet: curSheet, layout: curLayout } = sceneRef.current;
      const rel = curSheet.relationships.find((r) => r.id === relId);
      const layoutRel = curLayout.relationships.find((r) => r.id === relId);
      if (!rel || !layoutRel) return;
      cancelPointerOpRef.current?.();
      const activePointerId = e.pointerId;
      const sheetId = curSheet.id;
      setInteractingDom(true);
      const startX = e.clientX;
      const startY = e.clientY;
      const relStart = layoutRel.startPort ?? layoutRel.p0;
      const relEnd = layoutRel.endPort ?? layoutRel.p3;
      const baseC1 = rel.control1Offset ?? {
        dx: layoutRel.c1.x - (relStart.x + (relEnd.x - relStart.x) * 0.33),
        dy: layoutRel.c1.y - (relStart.y + (relEnd.y - relStart.y) * 0.33),
      };
      const baseC2 = rel.control2Offset ?? {
        dx: layoutRel.c2.x - (relStart.x + (relEnd.x - relStart.x) * 0.67),
        dy: layoutRel.c2.y - (relStart.y + (relEnd.y - relStart.y) * 0.67),
      };
      const baseOff = handle === "c1" ? baseC1 : baseC2;
      const otherOffset = handle === "c1" ? baseC2 : baseC1;
      let latestOffset = { ...baseOff };
      let moved = false;
      let frame = 0;

      const cleanup = () => {
        if (cancelPointerOpRef.current === cancel) cancelPointerOpRef.current = null;
        cancelAnimationFrame(frame);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
      };
      const cancel = () => {
        cleanup();
        setInteractingDom(false);
        setRelControlPreview(null);
      };
      const onCancel = (ev: PointerEvent) => {
        if (ev.pointerId === activePointerId) cancel();
      };
      const onMove = (ev: PointerEvent) => {
        if (ev.pointerId !== activePointerId) return;
        const scale = cameraRef.current.scale;
        latestOffset = {
          dx: baseOff.dx + (ev.clientX - startX) / scale,
          dy: baseOff.dy + (ev.clientY - startY) / scale,
        };
        moved = true;
        if (!frame) {
          frame = requestAnimationFrame(() => {
            frame = 0;
            setRelControlPreview({
              relId,
              handle,
              offset: latestOffset,
              fromId: rel.fromId,
              toId: rel.toId,
              otherOffset,
            });
          });
        }
      };
      const onUp = (ev: PointerEvent) => {
        if (ev.pointerId !== activePointerId) return;
        cleanup();
        setInteractingDom(false);
        setRelControlPreview(null);
        if (moved) {
          dispatch({
            type: "relationship/upsert",
            sheetId,
            relationship: {
              ...rel,
              control1Offset: handle === "c1" ? latestOffset : baseC1,
              control2Offset: handle === "c2" ? latestOffset : baseC2,
            },
          });
        }
      };
      cancelPointerOpRef.current = cancel;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
    },
    [readOnly, dispatch, setInteractingDom],
  );

  // Shift+Drag Marquee selection
  const handleCanvasPointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest("[data-topic-id]")) return;
    if (e.shiftKey && e.button === 0) {
      cancelPointerOpRef.current?.();
      const activePointerId = e.pointerId;
      const rect = containerRef.current!.getBoundingClientRect();
      const startX = e.clientX - rect.left;
      const startY = e.clientY - rect.top;
      const m: MarqueeState = { startX, startY, curX: startX, curY: startY };
      setMarquee(m);

      let marqueeRafId: number | null = null;
      const cleanup = () => {
        if (marqueeRafId !== null) {
          cancelAnimationFrame(marqueeRafId);
          marqueeRafId = null;
        }
        if (cancelPointerOpRef.current === cancel) cancelPointerOpRef.current = null;
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
      };
      const cancel = () => {
        cleanup();
        setMarquee(null);
      };
      const onCancel = (ev: PointerEvent) => {
        if (ev.pointerId === activePointerId) cancel();
      };
      const onMove = (ev: PointerEvent) => {
        if (ev.pointerId !== activePointerId) return;
        m.curX = ev.clientX - rect.left;
        m.curY = ev.clientY - rect.top;
        if (marqueeRafId === null) {
          marqueeRafId = requestAnimationFrame(() => {
            marqueeRafId = null;
            setMarquee({ ...m });
          });
        }
      };
      const onUp = (ev: PointerEvent) => {
        if (ev.pointerId !== activePointerId) return;
        cleanup();
        const cam = cameraRef.current;
        const minX = (Math.min(m.startX, m.curX) - cam.x) / cam.scale;
        const minY = (Math.min(m.startY, m.curY) - cam.y) / cam.scale;
        const maxX = (Math.max(m.startX, m.curX) - cam.x) / cam.scale;
        const maxY = (Math.max(m.startY, m.curY) - cam.y) / cam.scale;
        const hits = sceneRef.current.layout.spatialIndex.search({ minX, minY, maxX, maxY }).map((h) => h.topicId);
        selectTopics(hits);
        setMarquee(null);
      };
      cancelPointerOpRef.current = cancel;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
    }
  };

  // Clipboard Copy / Cut / Paste (Topics, Markdown/Multi-line text, and Images)
  useEffect(() => {
    const acceptsTopicClipboard = (event: ClipboardEvent) =>
      !event.defaultPrevented && !editingTopicId && !pitchMode &&
      acceptsCanvasInput(editorRootRef.current) && !isButtonOrLink(document.activeElement);

    const hasActiveTextSelection = () => {
      const sel = window.getSelection();
      return Boolean(sel && sel.toString().length > 0);
    };

    const onCopy = (e: ClipboardEvent) => {
      if (!acceptsTopicClipboard(e) || hasActiveTextSelection()) return;
      if (selectedTopicIds.length === 0) return;
      const bundle = serializeTopicsForClipboard(sheet, selectedTopicIds, doc.assets);
      if (!bundle) return;
      e.preventDefault();
      setInternalTopicClipboard(bundle);
      e.clipboardData?.setData(LOOMIND_CLIPBOARD_MIME, bundle.json);
      e.clipboardData?.setData("text/plain", bundle.text);
    };

    const onCut = (e: ClipboardEvent) => {
      if (readOnly || !acceptsTopicClipboard(e) || hasActiveTextSelection()) return;
      if (selectedTopicIds.length === 0) return;
      const bundle = serializeTopicsForClipboard(sheet, selectedTopicIds, doc.assets);
      if (!bundle) return;
      e.preventDefault();
      setInternalTopicClipboard(bundle);
      e.clipboardData?.setData(LOOMIND_CLIPBOARD_MIME, bundle.json);
      e.clipboardData?.setData("text/plain", bundle.text);
      const deletable = selectedTopicIds.filter((id) => id !== sheet.rootTopic.id);
      if (deletable.length > 0) {
        const firstParent = findTopicLocation(sheet, deletable[0])?.parent?.id ?? sheet.rootTopic.id;
        dispatch({ type: "topic/delete", sheetId: sheet.id, topicIds: deletable });
        selectTopics([firstParent]);
      }
    };

    const onPaste = (e: ClipboardEvent) => {
      if (readOnly || !acceptsTopicClipboard(e)) return;
      const targetId = selectedTopicIds[0];
      if (!targetId || !e.clipboardData) return;

      // 1. Image paste (aspect-ratio preserving + WebP compression)
      const file = Array.from(e.clipboardData.files).find((f) => f.type.startsWith("image/"));
      if (file) {
        e.preventDefault();
        void processImageFileForTopic(file, file.type).then((res) => {
          if (!res.ok) {
            reportRejection({
              code: "UNSUPPORTED_IMAGE_MIME",
              message:
                res.error === "IMAGE_TOO_LARGE"
                  ? t.topic.imageTooLarge
                  : t.topic.unsupportedImageMime,
            });
            return;
          }
          const existingAsset = findExistingInlineAssetBySha256(doc.assets, res.sha256, res.mimeType);
          const resourceId = existingAsset ? existingAsset.resourceId : generateId("img", deletedSet);
          dispatch({
            type: "topic/setImage",
            sheetId: sheet.id,
            topicId: targetId,
            image: { resourceId, width: res.displayWidth, height: res.displayHeight, pos: "top" },
            ...(existingAsset
              ? {}
              : {
                  asset: {
                    resourceId,
                    mimeType: res.mimeType,
                    width: res.assetWidth,
                    height: res.assetHeight,
                    sha256: res.sha256,
                    dataBase64: res.dataBase64,
                  },
                }),
          });
        });
        return;
      }

      // 2. Structured topic subtree or multi-line / Markdown text paste
      const customJson = e.clipboardData.getData(LOOMIND_CLIPBOARD_MIME);
      const plainText = e.clipboardData.getData("text/plain");
      const takenIds = buildTakenTopicIds(sheet);
      const payload = deserializeClipboardPayload({
        customJson,
        plainText,
        internalFallback: getInternalTopicClipboard(),
        deletedIds: deletedSet,
        takenIds,
      });
      if (!payload || payload.topics.length === 0) return;

      e.preventDefault();
      const rejected = dispatch({
        type: "topic/insertSubtrees",
        sheetId: sheet.id,
        parentId: targetId,
        topics: payload.topics,
        assets: payload.assets,
      });
      if (!rejected) {
        selectTopics(payload.topics.map((t) => t.id));
      }
    };

    window.addEventListener("copy", onCopy);
    window.addEventListener("cut", onCut);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("copy", onCopy);
      window.removeEventListener("cut", onCut);
      window.removeEventListener("paste", onPaste);
    };
  }, [editorRootRef, readOnly, editingTopicId, pitchMode, selectedTopicIds, sheet, doc.assets, deletedSet, dispatch, reportRejection, selectTopics, t]);

  // Global keyboard matrix (with strict IME guard)
  const keyStateRef = useRef({
    readOnly,
    editingTopicId,
    pitchMode,
    selectedRelationshipId,
    selectedBoundaryId,
    drillRootId,
    connectSourceId,
    onCancelConnectRelationship,
  });
  keyStateRef.current = {
    readOnly,
    editingTopicId,
    pitchMode,
    selectedRelationshipId,
    selectedBoundaryId,
    drillRootId,
    connectSourceId,
    onCancelConnectRelationship,
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      const ks = keyStateRef.current;
      if (ks.editingTopicId || ks.pitchMode || !acceptsCanvasInput(editorRootRef.current)) return;

      const {
        sheet: curSheet,
        layout: curLayout,
        selectedTopicIds: curSelectedTopicIds,
        deletedSet: curDeletedSet,
        viewportSize: curViewportSize,
      } = sceneRef.current;
      const primaryId = curSelectedTopicIds[0];

      // Zoom keyboard shortcuts: Ctrl/Cmd + = / - / 0 (fit) / 1 (100%)
      if ((e.metaKey || e.ctrlKey) && !e.altKey) {
        const vw = curViewportSize.width || containerRef.current?.clientWidth || window.innerWidth;
        const vh = curViewportSize.height || containerRef.current?.clientHeight || window.innerHeight;
        if (e.key === "=" || e.key === "+") {
          e.preventDefault();
          userMovedCameraRef.current = true;
          const next = stepZoomCamera(cameraRef.current, "in", vw, vh);
          cameraRef.current = next;
          applyTransformDom(next);
          setCamera(next);
          return;
        }
        if (e.key === "-" || e.key === "_") {
          e.preventDefault();
          userMovedCameraRef.current = true;
          const next = stepZoomCamera(cameraRef.current, "out", vw, vh);
          cameraRef.current = next;
          applyTransformDom(next);
          setCamera(next);
          return;
        }
        if (e.key === "0") {
          e.preventDefault();
          userMovedCameraRef.current = false;
          const next = computeFitCameraRef.current(vw, vh);
          cameraRef.current = next;
          applyTransformDom(next);
          setCamera(next);
          return;
        }
        if (e.key === "1") {
          e.preventDefault();
          userMovedCameraRef.current = true;
          const next = resetZoomCentered(cameraRef.current, vw, vh, 1);
          cameraRef.current = next;
          applyTransformDom(next);
          setCamera(next);
          return;
        }
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        if (ks.readOnly) return;
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }

      if (isButtonOrLink(e.target)) {
        if (e.key === "Backspace") e.preventDefault();
        return;
      }

      if (
        (e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "ArrowLeft" || e.key === "ArrowRight") &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey
      ) {
        e.preventDefault();
        const nextId = findNextTopicByArrow(curSheet, curLayout, primaryId, e.key as ArrowDirection);
        if (nextId) {
          pendingArrowFocus.current = nextId;
          selectTopics([nextId]);
          const nextNode = curLayout.nodes.get(nextId);
          if (nextNode) {
            const pan = computePanToRevealNode(nextNode, cameraRef.current, curViewportSize);
            if (pan) {
              userMovedCameraRef.current = true;
              const nextCam = { ...cameraRef.current, ...pan };
              cameraRef.current = nextCam;
              applyTransformDom(nextCam);
              setCamera(nextCam);
            }
          }
        }
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "d" && primaryId && !ks.readOnly) {
        e.preventDefault();
        if (primaryId === curSheet.rootTopic.id) return;
        const loc = findTopicLocation(curSheet, primaryId);
        if (!loc?.parent) return;
        const takenIds = buildTakenTopicIds(curSheet);
        const cloned = cloneTopicWithFreshIds(loc.topic, curDeletedSet, takenIds);
        const rejected = dispatch({
          type: "topic/insertSubtrees",
          sheetId: curSheet.id,
          parentId: loc.parent.id,
          index: loc.index + 1,
          topics: [cloned],
        });
        if (!rejected) {
          selectTopics([cloned.id]);
        }
        return;
      }

      if (e.key === "F6" && primaryId) {
        e.preventDefault();
        setDrillRootId(ks.drillRootId === primaryId ? null : primaryId === curSheet.rootTopic.id ? null : primaryId);
        return;
      }

      if (e.key === " " && primaryId) {
        e.preventDefault();
        dispatch({ type: "topic/toggleCollapse", sheetId: curSheet.id, topicId: primaryId });
        return;
      }

      if (ks.readOnly) return;

      if (e.key === "Tab" && primaryId) {
        e.preventDefault();
        const newId = generateId("t", curDeletedSet);
        setInitialEditChar(undefined);
        insertAndEditTopic(storeApi.getState(), { type: "topic/addChild", sheetId: curSheet.id, parentId: primaryId, newId });
        return;
      }

      if (e.key === "Enter" && primaryId && primaryId !== curSheet.rootTopic.id) {
        e.preventDefault();
        const newId = generateId("t", curDeletedSet);
        setInitialEditChar(undefined);
        if (e.metaKey || e.ctrlKey) {
          insertAndEditTopic(storeApi.getState(), { type: "topic/addParent", sheetId: curSheet.id, targetId: primaryId, newId });
        } else {
          insertAndEditTopic(storeApi.getState(), {
            type: "topic/addSibling",
            sheetId: curSheet.id,
            targetId: primaryId,
            position: "after",
            newId,
          });
        }
        return;
      }

      if (e.key === "F2" && primaryId) {
        e.preventDefault();
        setInitialEditChar(undefined);
        setEditingTopicId(primaryId);
        return;
      }

      if (e.key === "Escape" && ks.connectSourceId) {
        e.preventDefault();
        ks.onCancelConnectRelationship?.();
        return;
      }

      if (e.key === "Delete" || e.key === "Backspace") {
        if (ks.selectedRelationshipId) {
          e.preventDefault();
          dispatch({ type: "relationship/remove", sheetId: curSheet.id, relationshipId: ks.selectedRelationshipId });
          selectRelationship(null);
        } else if (ks.selectedBoundaryId) {
          e.preventDefault();
          dispatch({ type: "boundary/remove", sheetId: curSheet.id, boundaryId: ks.selectedBoundaryId });
          selectBoundary(null);
        } else if (curSelectedTopicIds.length > 0) {
          e.preventDefault();
          const deletable = curSelectedTopicIds.filter((id) => id !== curSheet.rootTopic.id);
          if (deletable.length > 0) {
            const nextFocusId = pickFocusTopicAfterDelete(curSheet, deletable);
            dispatch({ type: "topic/delete", sheetId: curSheet.id, topicIds: deletable });
            selectTopics([nextFocusId]);
          }
        }
        return;
      }

      // Direct printable character typing -> start TipTap immediately (only when focus is inside canvas)
      if (
        primaryId &&
        containerRef.current?.contains(document.activeElement) &&
        e.key.length === 1 &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey
      ) {
        e.preventDefault();
        setInitialEditChar(e.key);
        setEditingTopicId(primaryId);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    storeApi,
    dispatch,
    undo,
    redo,
    selectTopics,
    selectRelationship,
    selectBoundary,
    setEditingTopicId,
    setDrillRootId,
    applyTransformDom,
    containerRef,
    editorRootRef,
    setCamera,
    userMovedCameraRef,
  ]);

  const handleSelectTopic = useCallback(
    (topicId: string, e: React.MouseEvent) => {
      e.stopPropagation();
      ensureTopicEditorPreloaded();
      if (connectSourceId) {
        if (topicId !== connectSourceId) {
          onCompleteConnectRelationship?.(topicId);
        }
        return;
      }
      if (e.metaKey || e.ctrlKey || e.shiftKey) {
        const { selectedSet: curSet, selectedTopicIds: curIds } = sceneRef.current;
        const next = curSet.has(topicId)
          ? curIds.filter((id) => id !== topicId)
          : [...curIds, topicId];
        selectTopics(next);
      } else {
        selectTopics([topicId]);
      }
      if (!editingTopicId) {
        restoreTopicDomFocus(containerRef.current, topicId);
      }
    },
    [selectTopics, connectSourceId, onCompleteConnectRelationship, editingTopicId, containerRef, ensureTopicEditorPreloaded],
  );

  const handleCommitEdit = useCallback(
    (topicId: string, title: RichTextDoc) => {
      const shouldRestoreFocus = Boolean(containerRef.current?.contains(document.activeElement));
      dispatch({ type: "topic/setTitle", sheetId: sheet.id, topicId, title }, { coalesceKey: `edit:${topicId}` });
      setEditingTopicId(null);
      setInitialEditChar(undefined);
      if (shouldRestoreFocus) restoreTopicDomFocus(containerRef.current, topicId);
    },
    [dispatch, sheet.id, setEditingTopicId, containerRef],
  );

  const handleDoubleClickBlank = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest("[data-topic-id]")) return;
    const world = screenToWorld(e.clientX, e.clientY);
    const newId = generateId("flt", deletedSet);
    setInitialEditChar(undefined);
    insertAndEditTopic(storeApi.getState(), { type: "topic/addFloating", sheetId: sheet.id, newId, pos: world });
  };

  // Multi-selection actions
  const addBoundaryForSelection = () => {
    const first = selectedTopicIds[0];
    if (!first) return;
    const firstLoc = findTopicLocation(sheet, first);
    let target: { kind: "subtree"; topicId: string } | { kind: "range"; parentId: string; startIndex: number; endIndex: number } = {
      kind: "subtree",
      topicId: first,
    };
    if (selectedTopicIds.length > 1 && firstLoc?.parent) {
      const indices = selectedTopicIds
        .map((id) => firstLoc.parent!.children.findIndex((c) => c.id === id))
        .filter((i) => i >= 0);
      if (indices.length > 1) {
        target = {
          kind: "range",
          parentId: firstLoc.parent.id,
          startIndex: Math.min(...indices),
          endIndex: Math.max(...indices),
        };
      }
    }
    dispatch({
      type: "boundary/upsert",
      sheetId: sheet.id,
      boundary: {
        id: generateId("bnd", deletedSet),
        target,
        shape: "rounded",
        title: t.canvas.defaultGroupBoundary,
      },
    });
  };

  const addSummaryForSelection = () => {
    const first = selectedTopicIds[0];
    if (!first) return;
    const loc = findTopicLocation(sheet, first);
    if (!loc || !loc.parent) return;
    const indices = selectedTopicIds
      .map((id) => loc.parent!.children.findIndex((c) => c.id === id))
      .filter((i) => i >= 0);
    const startIndex = Math.min(...indices);
    const endIndex = Math.max(...indices);
    dispatch({
      type: "summary/upsert",
      sheetId: sheet.id,
      summary: {
        id: generateId("sum", deletedSet),
        parentId: loc.parent.id,
        startIndex,
        endIndex,
        brace: "curly",
        topic: createTopic(generateId("sumt", deletedSet), t.canvas.defaultGroupSummary),
      },
    });
  };

  const draggedTopicId = dragState?.topicId;
  const draggedSubtreeIds = useMemo(() => {
    if (!draggedTopicId) return undefined;
    const startTopic = topicMap.get(draggedTopicId);
    if (!startTopic) return undefined;
    const ids = new Set<string>();
    const walk = (t: MindmapTopic) => {
      ids.add(t.id);
      if (!t.collapsed) {
        for (let i = 0; i < t.children.length; i++) walk(t.children[i]);
      }
    };
    walk(startTopic);
    return ids;
  }, [draggedTopicId, topicMap]);

  const dragGhostOffset = useMemo(
    () => (dragState ? { dx: dragState.dx, dy: dragState.dy } : null),
    [dragState],
  );

  const dropTargetBox: LayoutBox | null =
    dragState?.dropTargetId
      ? layout.nodes.get(dragState.dropTargetId)?.contentBox ?? null
      : null;

  const handleStartEditTopic = useCallback(
    (id: string) => {
      if (readOnly) return;
      ensureTopicEditorPreloaded();
      setInitialEditChar(undefined);
      setEditingTopicId(id);
    },
    [readOnly, ensureTopicEditorPreloaded, setEditingTopicId],
  );

  const handleCancelEdit = useCallback(() => {
    const focusId = editingTopicId ?? sceneRef.current.selectedTopicIds[0];
    setEditingTopicId(null);
    setInitialEditChar(undefined);
    restoreTopicDomFocus(containerRef.current, focusId);
  }, [editingTopicId, setEditingTopicId, containerRef]);

  const handleToggleCollapse = useCallback(
    (id: string) => dispatch({ type: "topic/toggleCollapse", sheetId: sheet.id, topicId: id }),
    [dispatch, sheet.id],
  );

  const handleToggleTask = useCallback(
    (id: string) => dispatch({ type: "topic/toggleTask", sheetId: sheet.id, topicId: id }),
    [dispatch, sheet.id],
  );

  const pendingTopicLink = useRef<{ sheetId: string; topicId: string } | null>(null);
  useLayoutEffect(() => {
    const target = pendingTopicLink.current;
    if (!target) return;
    pendingTopicLink.current = null;
    if (sheet.id !== target.sheetId || selectedTopicIds[0] !== target.topicId) return;
    const node = layout.nodes.get(target.topicId);
    if (!node) return;
    const pan = computePanToRevealNode(node, cameraRef.current, viewportSize);
    if (!pan) return;
    userMovedCameraRef.current = true;
    const next = { ...cameraRef.current, ...pan };
    applyTransformDom(next);
    setCamera(next);
  }, [sheet.id, selectedTopicIds, layout, viewportSize, applyTransformDom, setCamera, userMovedCameraRef]);

  const handleNavigateHref = useCallback(
    (href: NonNullable<MindmapTopic["href"]>) => {
      const { doc: curDoc, sheet: curSheet, topicMap: curTopicMap } = sceneRef.current;
      if (href.kind === "mapTopic") {
        onNavigateCrossMapHref?.(href.mapId, href.target);
        return;
      }
      if (href.kind === "sheet") {
        if (curDoc.sheets.some((s) => s.id === href.target)) {
          dispatch({ type: "sheet/switch", sheetId: href.target });
        }
        return;
      }
      if (href.kind !== "topic") return;
      const targetSheet =
        findTopicLocation(curSheet, href.target)
          ? curSheet
          : curDoc.sheets.find((s) => s.id !== curSheet.id && Boolean(findTopicLocation(s, href.target)));
      if (!targetSheet) return;
      const switching = targetSheet.id !== curSheet.id;
      if (switching && dispatch({ type: "sheet/switch", sheetId: targetSheet.id })) return;
      const ancestors = findAncestorTopicIds(targetSheet, href.target);
      if (drillRootId && (switching || (href.target !== drillRootId && !ancestors.includes(drillRootId)))) {
        setDrillRootId(null);
      }
      const targetMap = switching ? collectAllTopics(targetSheet) : curTopicMap;
      for (const ancestorId of ancestors) {
        if (!targetMap.get(ancestorId)?.collapsed) continue;
        if (dispatch({ type: "topic/toggleCollapse", sheetId: targetSheet.id, topicId: ancestorId, collapsed: false })) return;
      }
      pendingTopicLink.current = { sheetId: targetSheet.id, topicId: href.target };
      selectTopics([href.target]);
    },
    [dispatch, drillRootId, setDrillRootId, selectTopics, onNavigateCrossMapHref],
  );

  const handleContextMenuTopic = useCallback(
    (id: string, e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      selectTopics([id]);
      onOpenContextMenu?.(id, { x: e.clientX, y: e.clientY });
    },
    [selectTopics, onOpenContextMenu],
  );

  const handleUpdateCallout = useCallback(
    (topicId: string, text: string | null) => {
      const { sheet: curSheet, topicMap: curTopicMap, deletedSet: curDeleted } = sceneRef.current;
      const existing = curTopicMap.get(topicId)?.callout;
      if (text === null || text.trim().length === 0) {
        dispatch({ type: "topic/setCallout", sheetId: curSheet.id, topicId, callout: null });
      } else {
        const trimmed = text.trim();
        if (existing && richTextToPlainText(existing.title) === trimmed) return;
        dispatch({
          type: "topic/setCallout",
          sheetId: curSheet.id,
          topicId,
          callout: {
            id: existing?.id ?? generateId("co", curDeleted),
            title: updateRichTextPlainText(existing?.title, trimmed),
            ...(existing?.style ? { style: existing.style } : {}),
          },
        });
      }
    },
    [dispatch],
  );

  const handleAddChildQuick = useCallback(
    (parentId: string) => {
      const { sheet: curSheet, deletedSet: curDeleted } = sceneRef.current;
      const newId = generateId("t", curDeleted);
      setInitialEditChar(undefined);
      insertAndEditTopic(storeApi.getState(), { type: "topic/addChild", sheetId: curSheet.id, parentId, newId });
    },
    [storeApi],
  );

  const singleSelectedId = selectedTopicIds.length === 1 ? selectedTopicIds[0] : null;
  const singleSelectedTopic = singleSelectedId ? topicMap.get(singleSelectedId) : undefined;
  const singleSelectedNode = singleSelectedId ? renderLayout.nodes.get(singleSelectedId) : undefined;
  const selectedRelationship = selectedRelationshipId
    ? sheet.relationships.find((r) => r.id === selectedRelationshipId)
    : undefined;
  const selectedLayoutRelationship = selectedRelationshipId
    ? svgLayout.relationships.find((r) => r.id === selectedRelationshipId)
    : undefined;
  const selectedBoundary = selectedBoundaryId
    ? sheet.boundaries.find((b) => b.id === selectedBoundaryId)
    : undefined;
  const selectedLayoutBoundary = selectedBoundaryId
    ? svgLayout.boundaries.find((b) => b.id === selectedBoundaryId)
    : undefined;
  const recolorSwatches = useMemo(() => getMultiSelectRecolorSwatches(palette.isDark), [palette.isDark]);
  const connectSourceTopic = connectSourceId ? topicMap.get(connectSourceId) : undefined;

  const selectionAnnouncement = useMemo(
    () => buildSelectionAnnouncement(selectedTopicIds, topicMap, layout, t.a11y),
    [selectedTopicIds, topicMap, layout, t.a11y],
  );

  return (
    <div
      ref={containerRef}
      role="application"
      aria-roledescription={t.a11y.canvasRoleDesc}
      aria-label={t.a11y.canvasLabel(sheet.title, topicMap.size)}
      className={`mindmap-canvas-viewport relative h-full w-full flex-1 overflow-clip touch-none overscroll-none${isStreamingActive ? " is-interacting is-streaming" : ""}`}
      style={{
        contain: "layout paint",
        isolation: "isolate",
        ...canvasBackground(theme, palette),
      }}
      onPointerDown={handleCanvasPointerDown}
      onClick={() => {
        selectTopics([]);
        setEditingTopicId(null);
      }}
      onDoubleClick={readOnly ? undefined : handleDoubleClickBlank}
    >
      {/* Layer 1: GPU-accelerated world container */}
      <div
        ref={worldRef}
        className="mindmap-world absolute left-0 top-0"
        style={{
          transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.scale})`,
          transformOrigin: "0 0",
          visibility: cameraReady ? "visible" : "hidden",
        }}
      >
        <SvgLayer
          layout={svgLayout}
          camera={camera}
          viewportSize={viewportSize}
          isDarkCanvas={palette.isDark}
          canvasBgColor={palette.canvasBg}
          selectedRelationshipId={selectedRelationshipId}
          selectedBoundaryId={selectedBoundaryId}
          draggedSubtreeIds={draggedSubtreeIds}
          dragGhostOffset={dragGhostOffset}
          onSelectRelationship={selectRelationship}
          onSelectBoundary={selectBoundary}
          onStartDragControl={readOnly ? undefined : handleStartDragControl}
        />

        <NodeLayer
          sheetTitle={sheet.title}
          readOnly={readOnly}
          isDarkCanvas={palette.isDark}
          layout={renderLayout}
          topicMap={topicMap}
          assets={doc.assets}
          camera={camera}
          viewportSize={viewportSize}
          selectedIds={selectedSet}
          remotePeers={remotePeers}
          searchMatchedIds={searchMatchedIds}
          activeSearchMatchId={activeSearchMatchId}
          draggedTopicId={dragState?.topicId}
          draggedSubtreeIds={draggedSubtreeIds}
          dragGhostOffset={dragGhostOffset}
          widthPreview={widthPreview}
          editingTopicId={editingTopicId}
          initialEditChar={initialEditChar}
          onSelectTopic={handleSelectTopic}
          onStartEdit={handleStartEditTopic}
          onCommitEdit={handleCommitEdit}
          onCancelEdit={handleCancelEdit}
          onToggleCollapse={handleToggleCollapse}
          onToggleTask={handleToggleTask}
          onNavigateHref={handleNavigateHref}
          onPlayVideo={onPlayVideo}
          onOpenEvidence={onOpenEvidence}
          onOpenNote={onOpenNote}
          onOpenArtwork={connectSourceId || drillRootId || pitchMode || editingTopicId ? undefined : onOpenArtwork}
          onUpdateCallout={handleUpdateCallout}
          onStartDrag={handleStartDragTopic}
          onStartResizeWidth={handleStartResizeWidth}
          onContextMenu={handleContextMenuTopic}
        />

        {/* Spatial Diff Ghost Proposal Layer */}
        {!readOnly && pendingProposals && pendingProposals.length > 0 && onAcceptProposal && onRejectProposal && (
          <SpatialDiffLayer
            layout={renderLayout}
            proposals={pendingProposals}
            isDark={palette.isDark}
            onAccept={onAcceptProposal}
            onReject={onRejectProposal}
          />
        )}

        {/* Drop Target Ghost Indicator */}
        {dropTargetBox && dragState && (
          <div
            className="pointer-events-none absolute z-40 rounded-lg border-2 border-dashed border-blue-500 bg-blue-500/10"
            style={
              dragState.indicatorSide === "around"
                ? {
                    left: dropTargetBox.x - 4,
                    top: dropTargetBox.y - 4,
                    width: dropTargetBox.width + 8,
                    height: dropTargetBox.height + 8,
                  }
                : dragState.indicatorSide === "left" || dragState.indicatorSide === "right"
                  ? {
                      left:
                        dragState.indicatorSide === "left"
                          ? dropTargetBox.x - 6
                          : dropTargetBox.x + dropTargetBox.width + 2,
                      top: dropTargetBox.y,
                      width: 4,
                      height: dropTargetBox.height,
                      backgroundColor: "#3B82F6",
                      border: "none",
                    }
                  : {
                      left: dropTargetBox.x,
                      top:
                        dragState.indicatorSide === "top"
                          ? dropTargetBox.y - 6
                          : dropTargetBox.y + dropTargetBox.height + 2,
                      width: dropTargetBox.width,
                      height: 4,
                      backgroundColor: "#3B82F6",
                      border: "none",
                    }
            }
          />
        )}
      </div>

      {/* Layer 2: Screen-Space Overlays */}
      {workspaceCanvas && topicMap.size === 1 && !editingTopicId && !readOnly && !compactPreview && (
        <p className="editor-start-hint">
          <span className="sm:hidden">{t.canvas.startTouchHint}</span>
          <span className="hidden sm:inline">{t.canvas.startHintPrefix} · {t.canvas.startHintMiddle} <kbd>Tab</kbd> {t.canvas.startHintSuffix}</span>
        </p>
      )}
      {marquee && (
        <div
          className="pointer-events-none absolute rounded border border-blue-500 bg-blue-500/10"
          style={{
            left: Math.min(marquee.startX, marquee.curX),
            top: Math.min(marquee.startY, marquee.curY),
            width: Math.abs(marquee.curX - marquee.startX),
            height: Math.abs(marquee.curY - marquee.startY),
          }}
        />
      )}

      {/* Spatial Diff Floating Review Bar */}
      {!readOnly && pendingProposals && pendingProposals.length > 0 && onAcceptAllProposals && onRejectAllProposals && (
        <SpatialDiffBar
          proposals={pendingProposals}
          isDark={palette.isDark}
          onFocusTopic={(tid) => onFocusTopic?.(tid)}
          onAcceptAll={onAcceptAllProposals}
          onRejectAll={onRejectAllProposals}
        />
      )}

      {/* Relationship Connect Mode Guide Banner */}
      {!readOnly && connectSourceId && (
        <div
          role="status"
          data-connect-mode-banner="true"
          className="pointer-events-auto absolute left-1/2 top-3 z-40 flex max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-2 rounded-full border border-[var(--lm-iris-border)] bg-[var(--lm-bg-glass)] px-3.5 py-1.5 text-xs font-medium text-[var(--lm-text-primary)] shadow-xl backdrop-blur-xl"
        >
          <Link2 className="h-3.5 w-3.5 shrink-0 text-[var(--lm-iris)]" />
          <span className="truncate">
            {t.dock.connectGuide(
              connectSourceTopic ? richTextToPlainText(connectSourceTopic.title) || t.a11y.untitledTopic : t.a11y.untitledTopic,
            )}
          </span>
          <button
            type="button"
            onClick={() => onCancelConnectRelationship?.()}
            className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--lm-border-subtle)] px-2 py-0.5 text-[11px] text-[var(--lm-text-secondary)] hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
          >
            <X className="h-3 w-3" /> {t.dock.connectCancel}
          </button>
        </div>
      )}

      {/* Selected Topic Floating Quick Pill (desktop + touch friendly) */}
      {!readOnly &&
        !compactPreview &&
        !editingTopicId &&
        !dragState &&
        !connectSourceId &&
        !aiStreaming?.active &&
        singleSelectedTopic &&
        singleSelectedNode && (
          <TopicQuickPill
            topic={singleSelectedTopic}
            layoutNode={singleSelectedNode}
            spatialIndex={layout.spatialIndex}
            dockInset={dockInset}
            camera={camera}
            viewportSize={viewportSize}
            isDark={palette.isDark}
            onRunAiAction={onRunTopicAiAction}
            onAddChild={handleAddChildQuick}
            onToggleTask={handleToggleTask}
            onOpenNote={(tid) => onOpenNote?.(tid)}
            onOpenMoreMenu={(tid, pos) => onOpenContextMenu?.(tid, pos)}
          />
        )}

      {/* Selected Relationship / Boundary Inline Editor Popover (desktop + touch friendly) */}
      {!readOnly && selectedRelationship && selectedLayoutRelationship && (
        <RelationshipEditPopover
          relationship={selectedRelationship}
          layoutRelationship={selectedLayoutRelationship}
          camera={camera}
          viewportSize={viewportSize}
          onUpdate={(next) =>
            dispatch({ type: "relationship/upsert", sheetId: sheet.id, relationship: next })
          }
          onDelete={() => {
            dispatch({
              type: "relationship/remove",
              sheetId: sheet.id,
              relationshipId: selectedRelationship.id,
            });
            selectRelationship(null);
          }}
          onClose={() => selectRelationship(null)}
        />
      )}
      {!readOnly && selectedBoundary && selectedLayoutBoundary && (
        <BoundaryEditPopover
          boundary={selectedBoundary}
          layoutBoundary={selectedLayoutBoundary}
          camera={camera}
          viewportSize={viewportSize}
          onUpdate={(next) =>
            dispatch({ type: "boundary/upsert", sheetId: sheet.id, boundary: next })
          }
          onDelete={() => {
            dispatch({
              type: "boundary/remove",
              sheetId: sheet.id,
              boundaryId: selectedBoundary.id,
            });
            selectBoundary(null);
          }}
          onClose={() => selectBoundary(null)}
        />
      )}

      {/* Drill Down Breadcrumb (F6) */}
      {drillRootId && (
        <div className="absolute left-4 top-3 z-30 flex items-center gap-2 rounded-full border border-[var(--lm-border-strong)] bg-[var(--lm-bg-surface)]/95 px-3 py-1.5 text-xs font-medium text-[var(--lm-text-primary)] shadow-md backdrop-blur">
          <button
            type="button"
            onClick={() => setDrillRootId(null)}
            className="flex items-center gap-1 text-[var(--lm-accent-text)] hover:underline"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            {t.canvas.backToFullMap}
          </button>
          <span className="text-[var(--lm-text-muted)]">/</span>
          <span>
            {topicMap.get(drillRootId) ? richTextToPlainText(topicMap.get(drillRootId)!.title) : t.canvas.drilledFallback}
          </span>
        </div>
      )}

      {/* Multi-selection Floating Action Bar (replaces CanvasDock while >1 topics selected) */}
      {!readOnly && selectedTopicIds.length > 1 && (
        <div className="pointer-events-auto absolute bottom-3 left-1/2 z-30 flex max-w-[calc(100%-32px)] -translate-x-1/2 items-center gap-1 overflow-x-auto whitespace-nowrap rounded-[9px] border border-[var(--lm-border-strong)] bg-[var(--lm-bg-surface)]/95 px-2.5 py-1.5 text-xs font-medium text-[var(--lm-text-primary)] shadow-2xl backdrop-blur-md max-sm:bottom-2">
          <span className="px-1 text-[var(--lm-text-muted)]">{t.canvas.selectedCount(selectedTopicIds.length)}</span>
          <button
            type="button"
            onClick={addBoundaryForSelection}
            className="flex items-center gap-1 rounded-[6px] px-2 py-1 text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
          >
            <SquareDashedBottom className="h-3.5 w-3.5" /> {t.canvas.addBoundary}
          </button>
          <button
            type="button"
            onClick={addSummaryForSelection}
            className="flex items-center gap-1 rounded-[6px] px-2 py-1 text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
          >
            <BoxSelect className="h-3.5 w-3.5" /> {t.canvas.addSummary}
          </button>
          <Popover.Root>
            <Popover.Trigger asChild>
              <button
                type="button"
                className="flex items-center gap-1 rounded-[6px] px-2 py-1 text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
              >
                <Palette className="h-3.5 w-3.5" /> {t.canvas.recolor}
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                side="top"
                sideOffset={8}
                collisionPadding={8}
                data-editor-theme={palette.isDark ? "dark" : "light"}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                className="lm-editor-theme z-50 rounded-xl border border-[var(--lm-border-strong)] bg-[var(--lm-bg-glass)] p-2 text-xs text-[var(--lm-text-primary)] shadow-2xl backdrop-blur-xl"
              >
                <div className="flex items-center gap-1.5">
                  {recolorSwatches.map((swatch) => (
                    <Popover.Close asChild key={swatch.fillColor}>
                      <button
                        type="button"
                        aria-label={`${t.canvas.recolor}: ${swatch.label}`}
                        title={swatch.label}
                        onClick={() =>
                          dispatch({
                            type: "topic/setStyle",
                            sheetId: sheet.id,
                            topicIds: selectedTopicIds,
                            style: {
                              fillColor: swatch.fillColor,
                              strokeColor: swatch.strokeColor,
                              strokeWidth: 1.5,
                            },
                          })
                        }
                        className="h-6 w-6 rounded-full border-2 transition hover:scale-110"
                        style={{
                          backgroundColor: hex8ToCss(swatch.fillColor),
                          borderColor: hex8ToCss(swatch.strokeColor),
                        }}
                      />
                    </Popover.Close>
                  ))}
                  <div className="mx-0.5 h-4 w-px bg-[var(--lm-border-subtle)]" aria-hidden="true" />
                  <Popover.Close asChild>
                    <button
                      type="button"
                      onClick={() =>
                        dispatch({
                          type: "topic/setStyle",
                          sheetId: sheet.id,
                          topicIds: selectedTopicIds,
                          clear: true,
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
                    >
                      <Eraser className="h-3 w-3" /> {t.format.clearStyle}
                    </button>
                  </Popover.Close>
                </div>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
          {onOpenAi && (
            <button
              type="button"
              onClick={onOpenAi}
              className="flex items-center gap-1 rounded-[6px] bg-[var(--lm-accent-soft)] px-2 py-1 text-[var(--lm-accent-text)] transition hover:bg-[var(--lm-bg-hover)]"
            >
              <Sparkles className="h-3.5 w-3.5" /> {t.aiChat.title}
            </button>
          )}
        </div>
      )}
      {/* Screen-reader live region announcing focused/selected topic */}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {selectionAnnouncement}
      </div>
    </div>
  );
});

HybridCanvas.displayName = "HybridCanvas";
