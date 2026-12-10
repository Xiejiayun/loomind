import React, { useEffect, useState } from "react";
import { Trash2, X } from "lucide-react";
import type {
  CameraState,
  LayoutBoundary,
  LayoutRelationship,
  MindmapBoundary,
  MindmapRelationship,
  RelationshipSemanticKind,
} from "@loomind/core";
import { isImeComposingEvent } from "../chrome/input-guards.js";
import { useEditorI18n } from "../i18n.js";

const SEMANTIC_KINDS: readonly RelationshipSemanticKind[] = [
  "depends",
  "blocks",
  "supports",
  "contradicts",
  "relates",
];

const LINE_STYLES: readonly ("solid" | "dashed" | "dotted")[] = ["solid", "dashed", "dotted"];
const BOUNDARY_SHAPES: readonly MindmapBoundary["shape"][] = ["rounded", "cloud", "bracket", "waves"];

export interface RelationshipEditPopoverProps {
  relationship: MindmapRelationship;
  layoutRelationship: LayoutRelationship;
  camera: CameraState;
  viewportSize: { width: number; height: number };
  onUpdate: (next: MindmapRelationship) => void;
  onDelete: () => void;
  onClose: () => void;
}

export const RelationshipEditPopover: React.FC<RelationshipEditPopoverProps> = ({
  relationship,
  layoutRelationship,
  camera,
  viewportSize,
  onUpdate,
  onDelete,
  onClose,
}) => {
  const { t } = useEditorI18n();
  const [titleDraft, setTitleDraft] = useState(relationship.title ?? "");
  const [composing, setComposing] = useState(false);

  useEffect(() => {
    setTitleDraft(relationship.title ?? "");
  }, [relationship.id, relationship.title]);

  const startAnchor = layoutRelationship.startPort ?? layoutRelationship.p0;
  const endAnchor = layoutRelationship.endPort ?? layoutRelationship.p3;
  const anchorWorld = layoutRelationship.labelPos ?? {
    x: 0.125 * startAnchor.x + 0.375 * layoutRelationship.c1.x + 0.375 * layoutRelationship.c2.x + 0.125 * endAnchor.x,
    y: 0.125 * startAnchor.y + 0.375 * layoutRelationship.c1.y + 0.375 * layoutRelationship.c2.y + 0.125 * endAnchor.y,
  };
  const screenX = anchorWorld.x * camera.scale + camera.x;
  const screenY = anchorWorld.y * camera.scale + camera.y;
  const vw = Math.max(320, viewportSize.width || 640);
  const vh = Math.max(240, viewportSize.height || 480);
  const clampedX = Math.max(156, Math.min(vw - 156, screenX));
  const clampedY = Math.max(12, Math.min(vh - 180, screenY + 18));

  const currentDash = relationship.style?.dash ?? "dashed";

  const commitTitle = (value: string) => {
    const trimmed = value.trim();
    if (trimmed === (relationship.title ?? "")) return;
    const next: MindmapRelationship = { ...relationship };
    if (trimmed) next.title = trimmed;
    else delete next.title;
    onUpdate(next);
  };

  return (
    <div
      data-decoration-popover="relationship"
      role="dialog"
      aria-label={t.canvas.editRelationshipAria}
      className="pointer-events-auto absolute z-40 w-[296px] max-w-[calc(100%-1rem)] -translate-x-1/2 rounded-2xl border border-[var(--lm-border-strong)] bg-[var(--lm-bg-glass)] p-2.5 text-xs text-[var(--lm-text-primary)] shadow-[0_18px_48px_rgba(0,0,0,0.34)] backdrop-blur-2xl"
      style={{ left: clampedX, top: clampedY }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="mb-2 flex items-center gap-1.5">
        <input
          type="text"
          value={titleDraft}
          aria-label={t.canvas.relationshipLabelPlaceholder}
          placeholder={t.canvas.relationshipLabelPlaceholder}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onChange={(e) => setTitleDraft(e.target.value)}
          onBlur={() => commitTitle(titleDraft)}
          onKeyDown={(e) => {
            if (isImeComposingEvent(e, composing)) return;
            if (e.key === "Enter") {
              e.preventDefault();
              commitTitle(titleDraft);
              e.currentTarget.blur();
            } else if (e.key === "Escape") {
              e.preventDefault();
              setTitleDraft(relationship.title ?? "");
              onClose();
            }
          }}
          className="min-w-0 flex-1 rounded-lg border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-canvas)] px-2.5 py-1 text-xs text-[var(--lm-text-primary)] placeholder:text-[var(--lm-text-muted)] outline-none focus:border-[var(--lm-iris-border)] max-md:text-[16px]"
        />
        <button
          type="button"
          onClick={onDelete}
          aria-label={t.canvas.deleteRelationship}
          title={t.canvas.deleteRelationship}
          className="inline-grid h-7 w-7 shrink-0 place-items-center rounded-lg text-red-500 transition hover:bg-red-500/15"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label={t.closeDialog}
          title={t.closeDialog}
          className="inline-grid h-7 w-7 shrink-0 place-items-center rounded-lg text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="mb-2 flex flex-wrap gap-1">
        {SEMANTIC_KINDS.map((kind) => {
          const active = relationship.semanticKind === kind;
          return (
            <button
              key={kind}
              type="button"
              aria-pressed={active}
              onClick={() => {
                const next: MindmapRelationship = { ...relationship };
                if (active) delete next.semanticKind;
                else next.semanticKind = kind;
                onUpdate(next);
              }}
              className={`rounded-full border px-2 py-0.5 text-[10.5px] font-medium transition ${
                active
                  ? "border-[var(--lm-iris-border)] bg-[var(--lm-iris-soft)] text-[var(--lm-text-primary)]"
                  : "border-[var(--lm-border-subtle)] text-[var(--lm-text-secondary)] hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
              }`}
            >
              {t.canvas.semanticKinds[kind]}
            </button>
          );
        })}
      </div>

      <div className="flex items-center justify-between gap-1.5">
        <span className="text-[10.5px] text-[var(--lm-text-muted)]">{t.canvas.relationshipLineStyle}</span>
        <div className="flex items-center gap-1">
          {LINE_STYLES.map((dash) => {
            const active = currentDash === dash;
            const label =
              dash === "solid"
                ? t.canvas.lineSolid
                : dash === "dashed"
                  ? t.canvas.lineDashed
                  : t.canvas.lineDotted;
            return (
              <button
                key={dash}
                type="button"
                aria-pressed={active}
                onClick={() =>
                  onUpdate({
                    ...relationship,
                    style: { ...relationship.style, dash },
                  })
                }
                className={`rounded-md border px-2 py-0.5 text-[10.5px] font-medium transition ${
                  active
                    ? "border-[var(--lm-iris-border)] bg-[var(--lm-iris-soft)] text-[var(--lm-text-primary)]"
                    : "border-[var(--lm-border-subtle)] text-[var(--lm-text-secondary)] hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};

export interface BoundaryEditPopoverProps {
  boundary: MindmapBoundary;
  layoutBoundary: LayoutBoundary;
  camera: CameraState;
  viewportSize: { width: number; height: number };
  onUpdate: (next: MindmapBoundary) => void;
  onDelete: () => void;
  onClose: () => void;
}

export const BoundaryEditPopover: React.FC<BoundaryEditPopoverProps> = ({
  boundary,
  layoutBoundary,
  camera,
  viewportSize,
  onUpdate,
  onDelete,
  onClose,
}) => {
  const { t } = useEditorI18n();
  const [titleDraft, setTitleDraft] = useState(boundary.title ?? "");
  const [composing, setComposing] = useState(false);

  useEffect(() => {
    setTitleDraft(boundary.title ?? "");
  }, [boundary.id, boundary.title]);

  const vw = Math.max(320, viewportSize.width || 640);
  const vh = Math.max(240, viewportSize.height || 480);
  const badge = layoutBoundary.badgeBox;
  const screenX = badge
    ? (badge.x + badge.width / 2) * camera.scale + camera.x
    : vw / 2;
  const screenY = badge ? badge.y * camera.scale + camera.y - 54 : 56;
  const clampedX = Math.max(150, Math.min(vw - 150, screenX));
  const clampedY = Math.max(12, Math.min(vh - 140, screenY));

  const commitTitle = (value: string) => {
    const trimmed = value.trim();
    if (trimmed === (boundary.title ?? "")) return;
    const next: MindmapBoundary = { ...boundary };
    if (trimmed) next.title = trimmed;
    else delete next.title;
    onUpdate(next);
  };

  return (
    <div
      data-decoration-popover="boundary"
      role="dialog"
      aria-label={t.canvas.editBoundaryAria}
      className="pointer-events-auto absolute z-40 w-[280px] max-w-[calc(100%-1rem)] -translate-x-1/2 rounded-2xl border border-[var(--lm-border-strong)] bg-[var(--lm-bg-glass)] p-2.5 text-xs text-[var(--lm-text-primary)] shadow-[0_18px_48px_rgba(0,0,0,0.34)] backdrop-blur-2xl"
      style={{ left: clampedX, top: clampedY }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="mb-2 flex items-center gap-1.5">
        <input
          type="text"
          value={titleDraft}
          aria-label={t.canvas.boundaryLabelPlaceholder}
          placeholder={t.canvas.boundaryLabelPlaceholder}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onChange={(e) => setTitleDraft(e.target.value)}
          onBlur={() => commitTitle(titleDraft)}
          onKeyDown={(e) => {
            if (isImeComposingEvent(e, composing)) return;
            if (e.key === "Enter") {
              e.preventDefault();
              commitTitle(titleDraft);
              e.currentTarget.blur();
            } else if (e.key === "Escape") {
              e.preventDefault();
              setTitleDraft(boundary.title ?? "");
              onClose();
            }
          }}
          className="min-w-0 flex-1 rounded-lg border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-canvas)] px-2.5 py-1 text-xs text-[var(--lm-text-primary)] placeholder:text-[var(--lm-text-muted)] outline-none focus:border-[var(--lm-iris-border)] max-md:text-[16px]"
        />
        <button
          type="button"
          onClick={onDelete}
          aria-label={t.canvas.deleteBoundary}
          title={t.canvas.deleteBoundary}
          className="inline-grid h-7 w-7 shrink-0 place-items-center rounded-lg text-red-500 transition hover:bg-red-500/15"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label={t.closeDialog}
          title={t.closeDialog}
          className="inline-grid h-7 w-7 shrink-0 place-items-center rounded-lg text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="flex items-center justify-between gap-1.5">
        <span className="text-[10.5px] text-[var(--lm-text-muted)]">{t.canvas.boundaryShape}</span>
        <div className="flex items-center gap-1">
          {BOUNDARY_SHAPES.map((shape) => {
            const active = boundary.shape === shape;
            const label =
              shape === "rounded"
                ? t.canvas.boundaryShapeRounded
                : shape === "cloud"
                  ? t.canvas.boundaryShapeCloud
                  : shape === "bracket"
                    ? t.canvas.boundaryShapeBracket
                    : t.canvas.boundaryShapeWaves;
            return (
              <button
                key={shape}
                type="button"
                aria-pressed={active}
                onClick={() => onUpdate({ ...boundary, shape })}
                className={`rounded-md border px-2 py-0.5 text-[10.5px] font-medium transition ${
                  active
                    ? "border-[var(--lm-iris-border)] bg-[var(--lm-iris-soft)] text-[var(--lm-text-primary)]"
                    : "border-[var(--lm-border-subtle)] text-[var(--lm-text-secondary)] hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
