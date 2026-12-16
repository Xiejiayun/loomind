import React, { useRef } from "react";
import * as Popover from "@radix-ui/react-popover";
import {
  Braces,
  ChevronDown,
  CornerDownRight,
  FileText,
  ImagePlus,
  Link2,
  MessageSquare,
  Plus,
  Share2,
  Sigma,
  SquareDashedBottom,
  Trash2,
} from "lucide-react";
import {
  createRichText,
  createTopic,
  findTopicLocation,
  generateId,
} from "@loomind/core";
import { findExistingInlineAssetBySha256, processImageFileForTopic } from "../canvas/image-utils.js";
import { useMindmapStore } from "../context.js";
import { useEditorI18n } from "../i18n.js";

interface CanvasDockProps {
  isDark: boolean;
  onStartConnectRelationship?: (sourceTopicId: string) => void;
  onOpenNoteEditor?: (topicId: string) => void;
  onOpenEquationEditor?: (topicId: string) => void;
  onOpenHyperlinkEditor?: (topicId: string) => void;
}

export const CanvasDock: React.FC<CanvasDockProps> = React.memo(({
  isDark,
  onStartConnectRelationship,
  onOpenNoteEditor,
  onOpenEquationEditor,
  onOpenHyperlinkEditor,
}) => {
  const doc = useMindmapStore((s) => s.doc);
  const zenMode = useMindmapStore((s) => s.zenMode);
  const selectedTopicIds = useMindmapStore((s) => s.selectedTopicIds);
  const selectTopics = useMindmapStore((s) => s.selectTopics);
  const setEditingTopicId = useMindmapStore((s) => s.setEditingTopicId);
  const dispatch = useMindmapStore((s) => s.dispatch);
  const reportRejection = useMindmapStore((s) => s.reportRejection);
  const { t } = useEditorI18n();
  const imgInputRef = useRef<HTMLInputElement>(null);

  const sheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];

  if (zenMode || selectedTopicIds.length > 1) return null;

  const primaryId = selectedTopicIds[0] ?? sheet.rootTopic.id;
  const primaryTopic = findTopicLocation(sheet, primaryId)?.topic;
  const deletedSet = new Set(doc.deletedIds);

  const handleAddChild = () => {
    const newId = generateId("t", deletedSet);
    dispatch({ type: "topic/addChild", sheetId: sheet.id, parentId: primaryId, newId });
    selectTopics([newId]);
    requestAnimationFrame(() => setEditingTopicId(newId));
  };

  const handleAddSibling = () => {
    if (primaryId === sheet.rootTopic.id) {
      handleAddChild();
      return;
    }
    const newId = generateId("t", deletedSet);
    dispatch({
      type: "topic/addSibling",
      sheetId: sheet.id,
      targetId: primaryId,
      position: "after",
      newId,
    });
    selectTopics([newId]);
    requestAnimationFrame(() => setEditingTopicId(newId));
  };

  const handleAddBoundary = () => {
    dispatch({
      type: "boundary/upsert",
      sheetId: sheet.id,
      boundary: {
        id: generateId("bnd", deletedSet),
        target: { kind: "subtree", topicId: primaryId },
        shape: "rounded",
        title: t.dock.defaultBoundary,
      },
    });
  };

  const handleAddSummary = () => {
    const loc = findTopicLocation(sheet, primaryId);
    if (!loc?.parent) return;
    dispatch({
      type: "summary/upsert",
      sheetId: sheet.id,
      summary: {
        id: generateId("sum", deletedSet),
        parentId: loc.parent.id,
        startIndex: loc.index,
        endIndex: loc.index,
        brace: "curly",
        topic: createTopic(generateId("sumt", deletedSet), t.dock.defaultSummary),
      },
    });
  };

  const handleAddCallout = () => {
    dispatch({
      type: "topic/setCallout",
      sheetId: sheet.id,
      topicId: primaryId,
      callout: { id: generateId("co", deletedSet), title: createRichText(t.dock.defaultCallout) },
    });
  };

  const handleAddRelationship = () => {
    if (onStartConnectRelationship) {
      onStartConnectRelationship(primaryId);
      return;
    }
    const fromId = primaryId;
    const toId = sheet.rootTopic.children.find((c) => c.id !== fromId)?.id;
    if (!toId) return;
    dispatch({
      type: "relationship/upsert",
      sheetId: sheet.id,
      relationship: {
        id: generateId("rel", deletedSet),
        fromId,
        toId,
        title: t.dock.defaultRelationship,
      },
    });
  };

  const handleUploadImage = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";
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
        topicId: primaryId,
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
  };

  const hoverCls =
    "text-[var(--lm-text-secondary)] hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]";

  const sepCls = "mx-1 h-4 w-px shrink-0 bg-[var(--lm-border-subtle)] max-sm:hidden";
  const groupTitleCls =
    "px-2 pb-1.5 pt-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--lm-text-muted)]";

  return (
    <div
      className="pointer-events-auto absolute bottom-4 left-1/2 z-30 flex h-11 w-max -translate-x-1/2 items-center gap-1.5 overflow-x-auto whitespace-nowrap rounded-full border border-[var(--lm-border-strong)] bg-[var(--lm-bg-glass)] px-2.5 text-[12.5px] text-[var(--lm-text-primary)] shadow-[0_18px_48px_rgba(0,0,0,0.34),0_0_0_1px_rgba(255,255,255,0.06)_inset] backdrop-blur-2xl sm:max-w-[calc(100%-128px)]
        max-sm:bottom-2 max-sm:grid max-sm:h-auto max-sm:w-[calc(100%-1rem)] max-sm:max-w-96 max-sm:auto-cols-fr max-sm:grid-flow-col max-sm:rounded-2xl max-sm:px-1.5
        max-sm:[&>button]:min-h-11 max-sm:[&>button]:flex-col max-sm:[&>button]:justify-center max-sm:[&>button]:gap-0.5 max-sm:[&>button]:px-0"
      role="toolbar"
      aria-label={t.dock.toolbarAria}
    >
      <input
        ref={imgInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/svg+xml"
        className="hidden"
        onChange={handleUploadImage}
      />

      <button
        type="button"
        title={t.dock.addChildTitle}
        onClick={handleAddChild}
        className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-2 font-medium transition ${hoverCls}`}
      >
        <CornerDownRight className="h-3.5 w-3.5 shrink-0" />
        <span>{t.dock.subtopic}</span>
        <kbd className="hidden rounded-full border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-canvas)] px-1.5 py-px font-mono text-[9.5px] opacity-75 sm:inline">Tab</kbd>
      </button>

      <button
        type="button"
        title={t.dock.addSiblingTitle}
        onClick={handleAddSibling}
        className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-2 font-medium transition ${hoverCls}`}
      >
        <Plus className="h-3.5 w-3.5 shrink-0" />
        <span>{t.dock.sibling}</span>
      </button>

      <div className={sepCls} />

      <Popover.Root>
        <Popover.Trigger asChild>
          <button
            type="button"
            className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-2 font-medium transition ${hoverCls}`}
          >
            <ChevronDown className="order-last h-3 w-3 opacity-65 max-sm:order-first" />
            <span>{t.dock.insertElement}</span>
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            side="top"
            sideOffset={10}
            data-editor-theme={isDark ? "dark" : "light"}
            className="lm-editor-theme z-50 w-64 rounded-2xl border border-[var(--lm-border-strong)] bg-[var(--lm-bg-glass)] p-2.5 text-xs text-[var(--lm-text-primary)] shadow-[0_24px_64px_rgba(0,0,0,0.42)] backdrop-blur-2xl"
          >
            <div className={groupTitleCls}>{t.dock.structureGroup}</div>
            <div className="grid grid-cols-2 gap-1.5">
              <Popover.Close asChild>
                <PopItem icon={<Share2 className="h-3.5 w-3.5" />} label={t.dock.relationship} onClick={handleAddRelationship} hoverCls={hoverCls} />
              </Popover.Close>
              <Popover.Close asChild>
                <PopItem icon={<SquareDashedBottom className="h-3.5 w-3.5" />} label={t.dock.boundary} onClick={handleAddBoundary} hoverCls={hoverCls} />
              </Popover.Close>
              <Popover.Close asChild>
                <PopItem icon={<Braces className="h-3.5 w-3.5" />} label={t.dock.summary} onClick={handleAddSummary} hoverCls={hoverCls} />
              </Popover.Close>
              <Popover.Close asChild>
                <PopItem icon={<MessageSquare className="h-3.5 w-3.5" />} label={t.dock.callout} onClick={handleAddCallout} hoverCls={hoverCls} />
              </Popover.Close>
            </div>

            <div className="my-2 h-px bg-[var(--lm-border-subtle)]" />
            <div className={groupTitleCls}>{t.dock.richMediaGroup}</div>
            <div className="grid grid-cols-2 gap-1.5">
              <Popover.Close asChild>
                <PopItem icon={<ImagePlus className="h-3.5 w-3.5" />} label={t.dock.uploadImage} onClick={() => imgInputRef.current?.click()} hoverCls={hoverCls} />
              </Popover.Close>
              {primaryTopic?.image && (
                <Popover.Close asChild>
                  <PopItem
                    icon={<Trash2 className="h-3.5 w-3.5" />}
                    label={t.topic.deleteImage}
                    onClick={() => dispatch({ type: "topic/setImage", sheetId: sheet.id, topicId: primaryId })}
                    hoverCls={hoverCls}
                  />
                </Popover.Close>
              )}
              <Popover.Close asChild>
                <PopItem
                  icon={<Sigma className="h-3.5 w-3.5" />}
                  label={t.dock.equation}
                  onClick={() => {
                    if (onOpenEquationEditor) {
                      onOpenEquationEditor(primaryId);
                    } else {
                      dispatch({ type: "topic/setEquation", sheetId: sheet.id, topicId: primaryId, latex: "E = mc^2" });
                    }
                  }}
                  hoverCls={hoverCls}
                />
              </Popover.Close>
              <Popover.Close asChild>
                <PopItem
                  icon={<FileText className="h-3.5 w-3.5" />}
                  label={t.dock.note}
                  onClick={() => {
                    if (onOpenNoteEditor) {
                      onOpenNoteEditor(primaryId);
                    } else {
                      dispatch({ type: "topic/setNote", sheetId: sheet.id, topicId: primaryId, text: t.dock.defaultNote });
                    }
                  }}
                  hoverCls={hoverCls}
                />
              </Popover.Close>
              <Popover.Close asChild>
                <PopItem
                  icon={<Link2 className="h-3.5 w-3.5" />}
                  label={t.dock.hyperlink}
                  onClick={() => {
                    onOpenHyperlinkEditor?.(primaryId);
                  }}
                  hoverCls={hoverCls}
                />
              </Popover.Close>
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
});
CanvasDock.displayName = "CanvasDock";

const PopItem = React.forwardRef<
  HTMLButtonElement,
  {
    icon: React.ReactNode;
    label: string;
    onClick: () => void;
    hoverCls: string;
  } & React.ButtonHTMLAttributes<HTMLButtonElement>
>(({ icon, label, onClick, hoverCls, ...rest }, ref) => (
  <button
    ref={ref}
    type="button"
    onClick={onClick}
    {...rest}
    className={`flex w-full items-center gap-2 rounded-xl border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-surface)]/80 px-2.5 py-2 text-left font-medium transition hover:border-[var(--lm-iris-border)] ${hoverCls}`}
  >
    <span className="shrink-0 opacity-85">{icon}</span>
    <span className="truncate">{label}</span>
  </button>
));
PopItem.displayName = "PopItem";
