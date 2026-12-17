import React, { useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as Tabs from "@radix-ui/react-tabs";
import { FileText, Link2, Sigma, Trash2, X } from "lucide-react";
import {
  collectAllTopics,
  parseYouTubeUrl,
  richTextToPlainText,
  type MindmapSheet,
  type MindmapTopic,
} from "@loomind/core";
import { sanitizeSafeHref } from "../canvas/contrast.js";
import { EquationView } from "../canvas/EquationView.js";
import { useEditorI18n } from "../i18n.js";
import { isImeComposingEvent } from "./input-guards.js";
import { MarkdownNotePreview } from "./MarkdownNotePreview.js";

export type TopicInlineEditorModalState =
  | { kind: "note"; topicId: string }
  | { kind: "equation"; topicId: string }
  | { kind: "hyperlink"; topicId: string };

export interface TopicRichEditorDialogProps {
  state: TopicInlineEditorModalState | null;
  sheet: MindmapSheet;
  isDark: boolean;
  onSaveNote: (topicId: string, text: string) => void;
  onSaveEquation: (topicId: string, latex: string) => void;
  onSaveHref: (topicId: string, href: MindmapTopic["href"] | null) => void;
  onClose: () => void;
}

export const TopicRichEditorDialog: React.FC<TopicRichEditorDialogProps> = ({
  state,
  sheet,
  isDark,
  onSaveNote,
  onSaveEquation,
  onSaveHref,
  onClose,
}) => {
  const { t } = useEditorI18n();
  const topicMap = useMemo(() => (state ? collectAllTopics(sheet) : new Map<string, MindmapTopic>()), [state, sheet]);
  const topic = state ? topicMap.get(state.topicId) : undefined;

  const [noteText, setNoteText] = useState("");
  const [noteTab, setNoteTab] = useState<"write" | "preview">("write");
  const [latexText, setLatexText] = useState("");
  const [linkTab, setLinkTab] = useState<"url" | "topic">("url");
  const [urlValue, setUrlValue] = useState("https://");
  const [labelValue, setLabelValue] = useState("");
  const [topicQuery, setTopicQuery] = useState("");
  const [selectedTopicTarget, setSelectedTopicTarget] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);
  const noteComposingRef = React.useRef(false);
  const eqComposingRef = React.useRef(false);
  const urlComposingRef = React.useRef(false);

  useEffect(() => {
    if (!state || !topic) return;
    if (state.kind === "note") {
      setNoteText(topic.note?.text ?? "");
      setNoteTab("write");
    } else if (state.kind === "equation") {
      setLatexText(topic.equation?.latex ?? "E = mc^2");
    } else if (state.kind === "hyperlink") {
      const existing = topic.href;
      if (existing?.kind === "topic") {
        setLinkTab("topic");
        setSelectedTopicTarget(existing.target);
        setLabelValue(existing.label ?? "");
        setUrlValue("https://");
      } else if (existing?.kind === "url") {
        setLinkTab("url");
        setUrlValue(existing.target);
        setLabelValue(existing.label ?? "");
        setSelectedTopicTarget("");
      } else {
        setLinkTab("url");
        setUrlValue("https://");
        setLabelValue("");
        setSelectedTopicTarget("");
      }
      setTopicQuery("");
      setUrlError(null);
    }
  }, [state, topic]);

  const candidateTopics = useMemo(() => {
    if (!state || state.kind !== "hyperlink") return [];
    const q = topicQuery.trim().toLowerCase();
    const out: Array<{ id: string; title: string }> = [];
    for (const [id, item] of topicMap) {
      if (id === state.topicId) continue;
      const title = richTextToPlainText(item.title) || t.a11y.untitledTopic;
      if (!q || title.toLowerCase().includes(q)) {
        out.push({ id, title });
      }
    }
    return out.slice(0, 40);
  }, [state, topicMap, topicQuery, t.a11y.untitledTopic]);

  if (!state || !topic) return null;

  const topicTitle = richTextToPlainText(topic.title) || t.a11y.untitledTopic;
  const inputCls =
    "w-full rounded-xl border border-[var(--lm-border-strong)] bg-[var(--lm-bg-canvas)] px-3 py-2 text-xs text-[var(--lm-text-primary)] placeholder:text-[var(--lm-text-muted)] outline-none focus:border-[var(--lm-iris-border)] max-md:text-[16px]";

  const title =
    state.kind === "note"
      ? t.dock.noteDialogTitle
      : state.kind === "equation"
        ? t.dock.equationDialogTitle
        : t.dock.linkDialogTitle;

  const icon =
    state.kind === "note" ? (
      <FileText className="h-4 w-4 text-[var(--lm-iris)]" />
    ) : state.kind === "equation" ? (
      <Sigma className="h-4 w-4 text-[var(--lm-iris)]" />
    ) : (
      <Link2 className="h-4 w-4 text-[var(--lm-iris)]" />
    );

  const submitHyperlink = () => {
    if (linkTab === "url") {
      const trimmed = urlValue.trim();
      if (!trimmed || trimmed === "https://" || trimmed === "http://") {
        setUrlError(t.rejections.INVALID_HREF);
        return;
      }
      if (!sanitizeSafeHref(trimmed)) {
        setUrlError(t.rejections.INVALID_HREF);
        return;
      }
      setUrlError(null);
      onSaveHref(topic.id, {
        kind: "url",
        target: trimmed,
        ...(labelValue.trim() ? { label: labelValue.trim() } : {}),
      });
    } else {
      if (!selectedTopicTarget) return;
      const targetTopic = topicMap.get(selectedTopicTarget);
      const autoLabel = targetTopic ? richTextToPlainText(targetTopic.title) : undefined;
      onSaveHref(topic.id, {
        kind: "topic",
        target: selectedTopicTarget,
        ...(autoLabel ? { label: autoLabel.slice(0, 60) } : {}),
      });
    }
    onClose();
  };

  return (
    <Dialog.Root open onOpenChange={(next) => { if (!next) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay
          className={`fixed inset-0 z-50 backdrop-blur-sm ${isDark ? "bg-black/60" : "bg-slate-950/35"}`}
        />
        <Dialog.Content
          data-editor-theme={isDark ? "dark" : "light"}
          className="lm-editor-theme fixed left-1/2 top-1/2 z-50 w-[480px] max-w-[92vw] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-[var(--lm-border-strong)] bg-[var(--lm-bg-glass)] p-5 text-[var(--lm-text-primary)] shadow-[0_24px_64px_rgba(0,0,0,0.45)] backdrop-blur-2xl"
        >
          <div className="mb-3 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <Dialog.Title className="flex items-center gap-2 text-sm font-semibold">
                {icon}
                <span>{title}</span>
              </Dialog.Title>
              <Dialog.Description className="mt-0.5 truncate text-[11px] text-[var(--lm-text-secondary)]">
                {topicTitle}
              </Dialog.Description>
            </div>
            <Dialog.Close
              aria-label={t.closeDialog}
              className="rounded-lg p-1 text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
            >
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>

          {state.kind === "note" && (
            <div className="space-y-3">
              <Tabs.Root value={noteTab} onValueChange={(v) => setNoteTab(v as "write" | "preview")}>
                <Tabs.List className="mb-2.5 grid grid-cols-2 gap-1 rounded-xl border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-canvas)] p-1 text-xs">
                  <Tabs.Trigger
                    value="write"
                    className="rounded-lg py-1 font-medium text-[var(--lm-text-secondary)] transition data-[state=active]:bg-[var(--lm-bg-elevated)] data-[state=active]:text-[var(--lm-text-primary)]"
                  >
                    {t.dock.noteTabWrite}
                  </Tabs.Trigger>
                  <Tabs.Trigger
                    value="preview"
                    className="rounded-lg py-1 font-medium text-[var(--lm-text-secondary)] transition data-[state=active]:bg-[var(--lm-bg-elevated)] data-[state=active]:text-[var(--lm-text-primary)]"
                  >
                    {t.dock.noteTabPreview}
                  </Tabs.Trigger>
                </Tabs.List>
                <Tabs.Content value="write" className="outline-none">
                  <textarea
                    autoFocus
                    rows={7}
                    value={noteText}
                    onCompositionStart={() => {
                      noteComposingRef.current = true;
                    }}
                    onCompositionEnd={() => {
                      noteComposingRef.current = false;
                    }}
                    onChange={(e) => setNoteText(e.target.value)}
                    onKeyDown={(e) => {
                      if (isImeComposingEvent(e, noteComposingRef.current)) return;
                      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                        e.preventDefault();
                        onSaveNote(topic.id, noteText.trim());
                        onClose();
                      }
                    }}
                    placeholder={t.dock.noteDialogPlaceholder}
                    className={`${inputCls} resize-y leading-relaxed`}
                  />
                </Tabs.Content>
                <Tabs.Content value="preview" className="outline-none">
                  <MarkdownNotePreview markdown={noteText} emptyLabel={t.dock.notePreviewEmpty} />
                </Tabs.Content>
              </Tabs.Root>
              <div className="flex items-center justify-between gap-2">
                {topic.note?.text ? (
                  <button
                    type="button"
                    onClick={() => {
                      onSaveNote(topic.id, "");
                      onClose();
                    }}
                    className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs text-red-500 transition hover:bg-red-500/10"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> {t.dock.noteClear}
                  </button>
                ) : (
                  <span />
                )}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={onClose}
                    className="rounded-lg border border-[var(--lm-border-subtle)] px-3 py-1.5 text-xs text-[var(--lm-text-secondary)] hover:bg-[var(--lm-bg-hover)]"
                  >
                    {t.cancel}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onSaveNote(topic.id, noteText.trim());
                      onClose();
                    }}
                    className="rounded-lg bg-[var(--lm-button)] px-3.5 py-1.5 text-xs font-semibold text-[var(--lm-button-text)] hover:bg-[var(--lm-button-hover)]"
                  >
                    {t.dock.noteSave}
                  </button>
                </div>
              </div>
            </div>
          )}

          {state.kind === "equation" && (
            <div className="space-y-3">
              <input
                autoFocus
                type="text"
                value={latexText}
                onCompositionStart={() => {
                  eqComposingRef.current = true;
                }}
                onCompositionEnd={() => {
                  eqComposingRef.current = false;
                }}
                onChange={(e) => setLatexText(e.target.value)}
                onKeyDown={(e) => {
                  if (isImeComposingEvent(e, eqComposingRef.current)) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    onSaveEquation(topic.id, latexText.trim());
                    onClose();
                  }
                }}
                placeholder={t.dock.equationDialogPlaceholder}
                className={`${inputCls} font-mono`}
              />
              {latexText.trim() && (
                <div
                  data-equation-preview="true"
                  className="flex min-h-12 items-center justify-center rounded-xl border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-canvas)] px-3 py-2 text-[var(--lm-text-primary)]"
                >
                  <EquationView latex={latexText.trim()} />
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                {topic.equation?.latex ? (
                  <button
                    type="button"
                    onClick={() => {
                      onSaveEquation(topic.id, "");
                      onClose();
                    }}
                    className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs text-red-500 transition hover:bg-red-500/10"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> {t.dock.equationClear}
                  </button>
                ) : (
                  <span />
                )}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={onClose}
                    className="rounded-lg border border-[var(--lm-border-subtle)] px-3 py-1.5 text-xs text-[var(--lm-text-secondary)] hover:bg-[var(--lm-bg-hover)]"
                  >
                    {t.cancel}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onSaveEquation(topic.id, latexText.trim());
                      onClose();
                    }}
                    className="rounded-lg bg-[var(--lm-button)] px-3.5 py-1.5 text-xs font-semibold text-[var(--lm-button-text)] hover:bg-[var(--lm-button-hover)]"
                  >
                    {t.dock.equationSave}
                  </button>
                </div>
              </div>
            </div>
          )}

          {state.kind === "hyperlink" && (
            <Tabs.Root value={linkTab} onValueChange={(v) => setLinkTab(v as "url" | "topic")}>
              <Tabs.List className="mb-3 grid grid-cols-2 gap-1 rounded-xl border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-canvas)] p-1 text-xs">
                <Tabs.Trigger
                  value="url"
                  className="rounded-lg py-1.5 font-medium text-[var(--lm-text-secondary)] transition data-[state=active]:bg-[var(--lm-bg-elevated)] data-[state=active]:text-[var(--lm-text-primary)]"
                >
                  {t.dock.linkTabUrl}
                </Tabs.Trigger>
                <Tabs.Trigger
                  value="topic"
                  className="rounded-lg py-1.5 font-medium text-[var(--lm-text-secondary)] transition data-[state=active]:bg-[var(--lm-bg-elevated)] data-[state=active]:text-[var(--lm-text-primary)]"
                >
                  {t.dock.linkTabTopic}
                </Tabs.Trigger>
              </Tabs.List>

              <Tabs.Content value="url" className="space-y-2.5">
                <input
                  autoFocus
                  type="url"
                  value={urlValue}
                  onCompositionStart={() => {
                    urlComposingRef.current = true;
                  }}
                  onCompositionEnd={() => {
                    urlComposingRef.current = false;
                  }}
                  onChange={(e) => {
                    setUrlValue(e.target.value);
                    if (urlError) setUrlError(null);
                  }}
                  onKeyDown={(e) => {
                    if (isImeComposingEvent(e, urlComposingRef.current)) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      submitHyperlink();
                    }
                  }}
                  placeholder={t.dock.linkUrlPlaceholder}
                  className={inputCls}
                />
                {urlError && (
                  <p role="alert" className="text-[11px] font-medium text-red-500">
                    {urlError}
                  </p>
                )}
                {(() => {
                  const detectedYt = parseYouTubeUrl(urlValue);
                  if (!detectedYt) return null;
                  return (
                    <p
                      role="status"
                      data-youtube-detected="true"
                      className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300"
                    >
                      {t.dock.linkYouTubeDetected(detectedYt.formattedTime)}
                    </p>
                  );
                })()}
                <input
                  type="text"
                  value={labelValue}
                  onCompositionStart={() => {
                    urlComposingRef.current = true;
                  }}
                  onCompositionEnd={() => {
                    urlComposingRef.current = false;
                  }}
                  onChange={(e) => setLabelValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (isImeComposingEvent(e, urlComposingRef.current)) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      submitHyperlink();
                    }
                  }}
                  placeholder={t.dock.linkLabelPlaceholder}
                  className={inputCls}
                />
              </Tabs.Content>

              <Tabs.Content value="topic" className="space-y-2.5">
                <input
                  autoFocus
                  type="text"
                  value={topicQuery}
                  onChange={(e) => setTopicQuery(e.target.value)}
                  placeholder={t.dock.linkTopicSearch}
                  className={inputCls}
                />
                <div className="max-h-44 space-y-1 overflow-y-auto rounded-xl border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-canvas)] p-1.5">
                  {candidateTopics.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setSelectedTopicTarget(item.id)}
                      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                        selectedTopicTarget === item.id
                          ? "bg-[var(--lm-iris-soft)] font-semibold text-[var(--lm-text-primary)] ring-1 ring-[var(--lm-iris-border)]"
                          : "text-[var(--lm-text-secondary)] hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
                      }`}
                    >
                      <span className="truncate">{item.title}</span>
                    </button>
                  ))}
                  {candidateTopics.length === 0 && (
                    <div className="px-2 py-4 text-center text-[11px] text-[var(--lm-text-muted)]">
                      {t.cmdk.empty}
                    </div>
                  )}
                </div>
              </Tabs.Content>

              <div className="mt-4 flex items-center justify-between gap-2">
                {topic.href ? (
                  <button
                    type="button"
                    onClick={() => {
                      onSaveHref(topic.id, null);
                      onClose();
                    }}
                    className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs text-red-500 transition hover:bg-red-500/10"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> {t.dock.linkClear}
                  </button>
                ) : (
                  <span />
                )}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={onClose}
                    className="rounded-lg border border-[var(--lm-border-subtle)] px-3 py-1.5 text-xs text-[var(--lm-text-secondary)] hover:bg-[var(--lm-bg-hover)]"
                  >
                    {t.cancel}
                  </button>
                  <button
                    type="button"
                    onClick={submitHyperlink}
                    className="rounded-lg bg-[var(--lm-button)] px-3.5 py-1.5 text-xs font-semibold text-[var(--lm-button-text)] hover:bg-[var(--lm-button-hover)]"
                  >
                    {t.dock.linkSave}
                  </button>
                </div>
              </div>
            </Tabs.Root>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
