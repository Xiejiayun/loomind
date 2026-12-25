import React, { useEffect, useLayoutEffect, useRef } from "react";
import {
  Braces,
  ClipboardPaste,
  Copy,
  CopyPlus,
  CornerDownRight,
  FileText,
  Focus,
  Link2,
  MessageSquare,
  Plus,
  Scissors,
  Share2,
  Sparkles,
  SquareDashedBottom,
  Trash2,
  Unlink2,
} from "lucide-react";
import { createRichText, createTopic, findTopicLocation, generateId } from "@loomind/core";
import type { NodeAiActionKind } from "@loomind/ai";
import { pickFocusTopicAfterDelete } from "../canvas/craft-helpers.js";
import {
  buildTakenTopicIds,
  cloneTopicWithFreshIds,
  deserializeClipboardPayload,
  getInternalTopicClipboard,
  serializeTopicsForClipboard,
  setInternalTopicClipboard,
} from "../canvas/clipboard.js";
import { insertAndEditTopic } from "../canvas/insert-topic.js";
import { useMindmapStore, useMindmapStoreApi } from "../context.js";
import { useEditorI18n } from "../i18n.js";

const CONTEXT_AI_ACTIONS: NodeAiActionKind[] = [
  "expand",
  "deepDive",
  "diverge",
  "tasks",
  "elaborateNote",
  "summarize",
  "critique",
];

interface ContextMenuProps {
  menu: { topicId: string; x: number; y: number } | null;
  isDark?: boolean;
  readOnly?: boolean;
  onDetach: (topicId: string) => void;
  onClose: () => void;
  onOpenAiForTopic?: (topicId: string) => void;
  onRunAiActionForTopic?: (topicId: string, action: NodeAiActionKind) => void;
  onEditNote?: (topicId: string) => void;
  onEditHyperlink?: (topicId: string) => void;
  onStartConnectRelationship?: (topicId: string) => void;
}

export function computeContextMenuNextIndex(
  currentIndex: number,
  total: number,
  key: string,
): number | null {
  if (total <= 0) return null;
  if (key === "ArrowDown") {
    return currentIndex < 0 ? 0 : (currentIndex + 1) % total;
  }
  if (key === "ArrowUp") {
    return currentIndex < 0 ? total - 1 : (currentIndex - 1 + total) % total;
  }
  if (key === "Home") return 0;
  if (key === "End") return total - 1;
  return null;
}

export const ContextMenu: React.FC<ContextMenuProps> = ({
  menu,
  isDark = false,
  readOnly = false,
  onDetach,
  onClose,
  onOpenAiForTopic,
  onRunAiActionForTopic,
  onEditNote,
  onEditHyperlink,
  onStartConnectRelationship,
}) => {
  const doc = useMindmapStore((s) => s.doc);
  const dispatch = useMindmapStore((s) => s.dispatch);
  const selectTopics = useMindmapStore((s) => s.selectTopics);
  const storeApi = useMindmapStoreApi();
  const setDrillRootId = useMindmapStore((s) => s.setDrillRootId);
  const { t } = useEditorI18n();
  const menuRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useLayoutEffect(() => {
    const panel = menuRef.current;
    if (!menu || !panel) return;
    panel.style.left = `${Math.max(4, Math.min(menu.x, window.innerWidth - panel.offsetWidth - 4))}px`;
    panel.style.top = `${Math.max(4, Math.min(menu.y, window.innerHeight - panel.offsetHeight - 4))}px`;
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    requestAnimationFrame(() => {
      const firstBtn = menuRef.current?.querySelector<HTMLElement>("button:not([disabled])");
      (firstBtn ?? menuRef.current)?.focus({ preventScroll: true });
    });
    const hide = () => onCloseRef.current();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation?.();
        onCloseRef.current();
        return;
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End") {
        const panel = menuRef.current;
        if (!panel) return;
        const items = Array.from(
          panel.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])'),
        );
        const currentIdx = items.indexOf(document.activeElement as HTMLElement);
        const nextIdx = computeContextMenuNextIndex(currentIdx, items.length, e.key);
        if (nextIdx !== null) {
          e.preventDefault();
          e.stopImmediatePropagation?.();
          items[nextIdx]?.focus({ preventScroll: true });
        }
      }
    };
    window.addEventListener("click", hide);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("click", hide);
      window.removeEventListener("keydown", onKey, true);
      if (returnFocusRef.current?.isConnected) {
        returnFocusRef.current.focus({ preventScroll: true });
      }
    };
  }, [menu]);

  if (!menu) return null;

  const sheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
  const isRoot = menu.topicId === sheet.rootTopic.id;
  const topic = findTopicLocation(sheet, menu.topicId)?.topic;
  const deletedSet = new Set(doc.deletedIds);

  const run = (fn: () => void) => {
    fn();
    onClose();
  };

  const sepCls = "my-1 h-px bg-[var(--lm-border-subtle)]";

  return (
    <div
      ref={menuRef}
      role="menu"
      tabIndex={-1}
      data-editor-theme={isDark ? "dark" : "light"}
      className="lm-editor-theme fixed z-50 max-h-[calc(100dvh-8px)] min-w-[204px] overflow-y-auto rounded-2xl border border-[var(--lm-border-strong)] bg-[var(--lm-bg-glass)] p-1.5 text-xs text-[var(--lm-text-primary)] shadow-[0_24px_64px_rgba(0,0,0,0.44)] backdrop-blur-2xl outline-none"
      style={{ left: menu.x, top: menu.y }}
      onClick={(e) => e.stopPropagation()}
    >
      {onOpenAiForTopic && (
        <>
          <MenuItem
            icon={<Sparkles className="h-3.5 w-3.5 opacity-80" />}
            label={onRunAiActionForTopic ? t.contextMenu.askInChat : t.cmdk.openAiPanel}
            accent
            isDark={isDark}
            onClick={() => run(() => onOpenAiForTopic(menu.topicId))}
          />
          {!readOnly && onRunAiActionForTopic && (
            <div className="px-1.5 py-1">
              <div className="mb-1 px-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--lm-text-muted)]">
                {t.contextMenu.aiActionsHeading}
              </div>
              <div className="flex flex-wrap gap-1">
                {CONTEXT_AI_ACTIONS.map((action) => (
                  <button
                    key={action}
                    type="button"
                    role="menuitem"
                    onClick={() => run(() => onRunAiActionForTopic(menu.topicId, action))}
                    className="rounded-md border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-elevated)]/80 px-2 py-1 text-[11px] font-medium text-[var(--lm-text-secondary)] transition hover:border-[var(--lm-iris-border)] hover:bg-[var(--lm-iris-soft)] hover:text-[var(--lm-text-primary)]"
                  >
                    {t.aiChat.quickActions[action].label}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className={sepCls} />
        </>
      )}
      {!readOnly && (
        <>
          <MenuItem
            icon={<CornerDownRight className="h-3.5 w-3.5" />}
            label={t.contextMenu.addChild}
            isDark={isDark}
            onClick={() =>
              run(() => {
                const newId = generateId("t", deletedSet);
                const inserted = insertAndEditTopic(storeApi.getState(), {
                  type: "topic/addChild", sheetId: sheet.id, parentId: menu.topicId, newId,
                });
                if (inserted) returnFocusRef.current = null;
              })
            }
          />
          {!isRoot && (
            <MenuItem
              icon={<Plus className="h-3.5 w-3.5" />}
              label={t.contextMenu.addSibling}
              isDark={isDark}
              onClick={() =>
                run(() => {
                  const newId = generateId("t", deletedSet);
                  const inserted = insertAndEditTopic(storeApi.getState(), {
                    type: "topic/addSibling",
                    sheetId: sheet.id,
                    targetId: menu.topicId,
                    position: "after",
                    newId,
                  });
                  if (inserted) returnFocusRef.current = null;
                })
              }
            />
          )}
          {findTopicLocation(sheet, menu.topicId)?.parent && (
            <MenuItem
              icon={<Unlink2 className="h-3.5 w-3.5" />}
              label={t.contextMenu.detachToFloating}
              isDark={isDark}
              onClick={() => run(() => onDetach(menu.topicId))}
            />
          )}
          <div className={sepCls} />
        </>
      )}
      <MenuItem
        icon={<Copy className="h-3.5 w-3.5" />}
        label={t.contextMenu.copyTopic}
        isDark={isDark}
        onClick={() =>
          run(() => {
            const bundle = serializeTopicsForClipboard(sheet, [menu.topicId], doc.assets);
            if (!bundle) return;
            setInternalTopicClipboard(bundle);
            void navigator.clipboard?.writeText(bundle.text).catch(() => {});
          })
        }
      />
      {!readOnly && !isRoot && (
        <MenuItem
          icon={<Scissors className="h-3.5 w-3.5" />}
          label={t.contextMenu.cutTopic}
          isDark={isDark}
          onClick={() =>
            run(() => {
              const bundle = serializeTopicsForClipboard(sheet, [menu.topicId], doc.assets);
              if (!bundle) return;
              setInternalTopicClipboard(bundle);
              void navigator.clipboard?.writeText(bundle.text).catch(() => {});
              const nextFocusId = pickFocusTopicAfterDelete(sheet, [menu.topicId]);
              dispatch({ type: "topic/delete", sheetId: sheet.id, topicIds: [menu.topicId] });
              selectTopics([nextFocusId]);
            })
          }
        />
      )}
      {!readOnly && (
        <MenuItem
          icon={<ClipboardPaste className="h-3.5 w-3.5" />}
          label={t.contextMenu.pasteTopic}
          isDark={isDark}
          onClick={() => {
            onClose();
            const doPaste = (plainText: string | null) => {
              const payload = deserializeClipboardPayload({
                plainText,
                internalFallback: getInternalTopicClipboard(),
                deletedIds: deletedSet,
                takenIds: buildTakenTopicIds(sheet),
              });
              if (!payload || payload.topics.length === 0) return;
              const rejected = dispatch({
                type: "topic/insertSubtrees",
                sheetId: sheet.id,
                parentId: menu.topicId,
                topics: payload.topics,
                assets: payload.assets,
              });
              if (!rejected) selectTopics(payload.topics.map((item) => item.id));
            };
            if (navigator.clipboard?.readText) {
              void navigator.clipboard.readText().then(
                (text) => doPaste(text),
                () => doPaste(null),
              );
            } else {
              doPaste(null);
            }
          }}
        />
      )}
      {!readOnly && !isRoot && (
        <MenuItem
          icon={<CopyPlus className="h-3.5 w-3.5" />}
          label={t.contextMenu.duplicateTopic}
          isDark={isDark}
          onClick={() =>
            run(() => {
              const loc = findTopicLocation(sheet, menu.topicId);
              if (!loc?.parent) return;
              const cloned = cloneTopicWithFreshIds(loc.topic, deletedSet, buildTakenTopicIds(sheet));
              const rejected = dispatch({
                type: "topic/insertSubtrees",
                sheetId: sheet.id,
                parentId: loc.parent.id,
                index: loc.index + 1,
                topics: [cloned],
              });
              if (!rejected) selectTopics([cloned.id]);
            })
          }
        />
      )}
      {!readOnly && (
        <>
          <div className={sepCls} />
          <MenuItem
            icon={<MessageSquare className="h-3.5 w-3.5" />}
            label={t.contextMenu.addCallout}
            isDark={isDark}
            onClick={() =>
              run(() =>
                dispatch({
                  type: "topic/setCallout",
                  sheetId: sheet.id,
                  topicId: menu.topicId,
                  callout: { id: generateId("co", deletedSet), title: createRichText(t.contextMenu.defaultCallout) },
                }),
              )
            }
          />
          <MenuItem
            icon={<SquareDashedBottom className="h-3.5 w-3.5" />}
            label={t.contextMenu.addBoundary}
            isDark={isDark}
            onClick={() =>
              run(() =>
                dispatch({
                  type: "boundary/upsert",
                  sheetId: sheet.id,
                  boundary: {
                    id: generateId("bnd", deletedSet),
                    target: { kind: "subtree", topicId: menu.topicId },
                    shape: "rounded",
                    title: t.contextMenu.defaultBoundary,
                  },
                }),
              )
            }
          />
          {onEditNote && (
            <MenuItem
              icon={<FileText className="h-3.5 w-3.5" />}
              label={t.contextMenu.editNote}
              isDark={isDark}
              onClick={() => run(() => onEditNote(menu.topicId))}
            />
          )}
          {onEditHyperlink && (
            <MenuItem
              icon={<Link2 className="h-3.5 w-3.5" />}
              label={t.contextMenu.editHyperlink}
              isDark={isDark}
              onClick={() => run(() => onEditHyperlink(menu.topicId))}
            />
          )}
          {onStartConnectRelationship && (
            <MenuItem
              icon={<Share2 className="h-3.5 w-3.5" />}
              label={t.contextMenu.connectRelationship}
              isDark={isDark}
              onClick={() => run(() => onStartConnectRelationship(menu.topicId))}
            />
          )}
          {!isRoot && (
            <MenuItem
              icon={<Braces className="h-3.5 w-3.5" />}
              label={t.contextMenu.addSummary}
              isDark={isDark}
              onClick={() =>
                run(() => {
                  const loc = findTopicLocation(sheet, menu.topicId);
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
                      topic: createTopic(generateId("sumt", deletedSet), t.contextMenu.defaultSummary),
                    },
                  });
                })
              }
            />
          )}
        </>
      )}
      {!isRoot && (
        <MenuItem
          icon={<Focus className="h-3.5 w-3.5" />}
          label={t.contextMenu.drillDown}
          isDark={isDark}
          onClick={() => run(() => setDrillRootId(menu.topicId))}
        />
      )}
      {!readOnly && !isRoot && (
        <>
          <div className={sepCls} />
          <MenuItem
            icon={<Trash2 className="h-3.5 w-3.5 text-red-400" />}
            label={t.contextMenu.deleteTopic}
            danger
            isDark={isDark}
            onClick={() =>
              run(() => {
                const nextFocusId = pickFocusTopicAfterDelete(sheet, [menu.topicId]);
                dispatch({ type: "topic/delete", sheetId: sheet.id, topicIds: [menu.topicId] });
                selectTopics([nextFocusId]);
              })
            }
          />
        </>
      )}
      {!readOnly && topic?.image && (
        <MenuItem
          icon={<Trash2 className="h-3.5 w-3.5 text-red-400" />}
          label={t.topic.deleteImage}
          danger
          isDark={isDark}
          onClick={() => run(() => dispatch({ type: "topic/setImage", sheetId: sheet.id, topicId: menu.topicId }))}
        />
      )}
    </div>
  );
};

const MenuItem: React.FC<{
  icon: React.ReactNode;
  label: string;
  danger?: boolean;
  accent?: boolean;
  isDark: boolean;
  onClick: () => void;
}> = ({ icon, label, danger, accent, isDark, onClick }) => (
  <button
    type="button"
    role="menuitem"
    onClick={onClick}
    className={`flex w-full items-center gap-2 rounded-[5px] px-2.5 py-1.5 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--lm-iris-border)] ${
      danger
        ? isDark
          ? "text-red-400 hover:bg-red-500/15"
          : "text-red-600 hover:bg-red-50"
        : accent
          ? isDark
            ? "font-medium text-[#a5b0ff] hover:bg-[#5e6ad2]/20"
            : "font-medium text-[#4f5bd5] hover:bg-[#4f5bd5]/10"
          : "text-[var(--lm-text-secondary)] hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
    }`}
  >
    {icon}
    <span>{label}</span>
  </button>
);
