import React, { useLayoutEffect, useRef, useState } from "react";
import { richTextToPlainText, updateRichTextPlainText } from "@loomind/core";
import { PendingInlineEdit } from "../context.js";
import { useEditorI18n } from "../i18n.js";
import type { TopicEditorProps } from "./TopicEditor.js";

export type PlainTopicEditorMode = "loading" | "editing" | "failed";

interface PlainTopicEditorProps extends TopicEditorProps {
  mode: PlainTopicEditorMode;
  onInteract: () => void;
}

export const PlainTopicEditor: React.FC<PlainTopicEditorProps> = ({
  initialDoc, initialChar, textColor, onCommit, onCancel, mode, onInteract,
}) => {
  const { t } = useEditorI18n();
  const [original] = useState(initialDoc);
  const originalText = richTextToPlainText(original);
  const [dirty, setDirty] = useState(initialChar !== undefined && initialChar !== originalText);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const finished = useRef(false);
  const keepField = mode === "loading" ? onInteract : undefined;

  useLayoutEffect(() => {
    const field = fieldRef.current;
    if (!field) return;
    field.focus({ preventScroll: true });
    field.setSelectionRange(field.value.length, field.value.length);
  }, []);

  function finish(value?: string) {
    if (finished.current) return;
    finished.current = true;
    if (value === undefined) onCancel();
    else onCommit(updateRichTextPlainText(original, value));
  }

  return (
    <div
      className="relative min-w-[48px]"
      onPointerDown={event => event.stopPropagation()}
      onClick={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()}
    >
      {mode !== "loading" && (
        <span
          role="status"
          title={mode === "failed" ? t.errorBoundary.chunkLoadHint : undefined}
          className="absolute bottom-full left-1/2 mb-4 -translate-x-1/2 whitespace-nowrap rounded-md border border-[var(--lm-border-strong)] bg-[var(--lm-bg-surface)] px-2 py-1 text-xs font-medium text-[var(--lm-text-primary)] shadow-sm"
        >
          {t.topic.plainTextOnly}
        </span>
      )}
      {dirty && <PendingInlineEdit />}
      <textarea
        ref={fieldRef}
        aria-label={t.topic.plainTextOnly}
        defaultValue={initialChar ?? originalText}
        onChange={event => setDirty(event.currentTarget.value !== originalText)}
        rows={Math.min(4, original.content.length)}
        className="block w-full resize-none select-text bg-transparent p-0 outline-none"
        style={{ color: textColor, font: "inherit", textAlign: "inherit" }}
        onPointerDown={keepField}
        onCompositionStart={keepField}
        onInput={keepField}
        onKeyDown={event => {
          if (!["Shift", "Control", "Alt", "Meta"].includes(event.key)) keepField?.();
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key !== "Escape" && (event.key !== "Enter" || event.shiftKey)) return;
          event.preventDefault();
          event.stopPropagation();
          finish(event.key === "Escape" ? undefined : event.currentTarget.value);
        }}
        onBlur={event => finish(event.currentTarget.value)}
      />
    </div>
  );
};
