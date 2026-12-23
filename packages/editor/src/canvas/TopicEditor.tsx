import React, { useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useEditor, EditorContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import TextStyle from "@tiptap/extension-text-style";
import Color from "@tiptap/extension-color";
import Highlight from "@tiptap/extension-highlight";
import Link from "@tiptap/extension-link";
import { Bold, Code, Highlighter, Italic, RemoveFormatting, Strikethrough } from "lucide-react";
import type { RichTextDoc } from "@loomind/core";
import { InlineEditWarningContext, PendingInlineEdit } from "../context.js";
import { useEditorI18n } from "../i18n.js";
import {
  DEFAULT_HIGHLIGHT_HEX8,
  normalizeTipTapJson,
  richTextDocToTipTapJson,
} from "./rich-text-tiptap.js";

export interface TopicEditorProps {
  initialDoc: RichTextDoc;
  initialChar?: string;
  fontSize: number;
  fontWeight: number;
  textColor: string;
  onCommit: (doc: RichTextDoc) => void;
  onCancel: () => void;
}

export const TopicEditor: React.FC<TopicEditorProps & { onPrepared?: () => void }> = ({
  initialDoc,
  initialChar,
  fontSize,
  fontWeight,
  textColor,
  onCommit,
  onCancel,
  onPrepared,
}) => {
  const committedRef = useRef(false);
  const [originalContent] = useState(() => richTextDocToTipTapJson(initialDoc));
  const warnOnEdit = useContext(InlineEditWarningContext);
  const [hasSelection, setHasSelection] = useState(false);
  const { t } = useEditorI18n();

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({
        heading: false,
        bulletList: false,
        orderedList: false,
        blockquote: false,
        codeBlock: false,
        horizontalRule: false,
      }),
      TextStyle,
      Color,
      Highlight.configure({ multicolor: true }),
      Link.configure({ openOnClick: false }),
    ],
    content: initialChar
      ? { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: initialChar }] }] }
      : originalContent,
    autofocus: false,
    shouldRerenderOnTransaction: true,
    onSelectionUpdate: ({ editor: ed }) => {
      setHasSelection(!ed.state.selection.empty);
    },
  });

  const originalDoc = useMemo(
    () => warnOnEdit ? editor?.schema.nodeFromJSON(originalContent) : null,
    [editor, originalContent, warnOnEdit],
  );

  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (onPrepared) {
      onPrepared();
      return;
    }
    // TipTap's deferred autofocus can expose a native caret at the start on
    // WebKit. Its selection command clamps this position to the last text block.
    editor.commands.setTextSelection(editor.state.doc.content.size);
    editor.view.focus();
  }, [editor, onPrepared]);

  if (onPrepared) return null;

  const finishCommit = () => {
    if (committedRef.current || !editor) return;
    committedRef.current = true;
    onCommit(normalizeTipTapJson(editor.getJSON()));
  };

  const finishCancel = () => {
    if (committedRef.current) return;
    committedRef.current = true;
    onCancel();
  };

  return (
    <div
      className="relative min-w-[48px]"
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDownCapture={(e) => {
        // Strict Chinese IME guard
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          e.stopPropagation();
          finishCommit();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          finishCancel();
        }
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          finishCommit();
        }
      }}
    >
      {editor && originalDoc && !editor.state.doc.eq(originalDoc) && <PendingInlineEdit />}
      {/* Floating Rich Text Format Bubble — only appears when text is selected */}
      {editor && hasSelection && (
        <div
          className="absolute -top-10 left-1/2 z-50 flex -translate-x-1/2 items-center gap-0.5 rounded-lg border border-[var(--lm-border-strong)] bg-[var(--lm-bg-surface)] px-1.5 py-1 text-[var(--lm-text-primary)] shadow-xl backdrop-blur-md"
          onMouseDown={(e) => e.preventDefault()}
        >
          <button
            type="button"
            className={`rounded p-1 transition hover:bg-[var(--lm-bg-hover)] ${
              editor.isActive("bold")
                ? "bg-[var(--lm-iris-soft)] text-[var(--lm-iris)]"
                : "text-[var(--lm-text-secondary)] hover:text-[var(--lm-text-primary)]"
            }`}
            onClick={() => editor.chain().focus().toggleBold().run()}
            title={t.topic.bold}
            aria-label={t.topic.bold}
          >
            <Bold className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className={`rounded p-1 transition hover:bg-[var(--lm-bg-hover)] ${
              editor.isActive("italic")
                ? "bg-[var(--lm-iris-soft)] text-[var(--lm-iris)]"
                : "text-[var(--lm-text-secondary)] hover:text-[var(--lm-text-primary)]"
            }`}
            onClick={() => editor.chain().focus().toggleItalic().run()}
            title={t.topic.italic}
            aria-label={t.topic.italic}
          >
            <Italic className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className={`rounded p-1 transition hover:bg-[var(--lm-bg-hover)] ${
              editor.isActive("strike")
                ? "bg-[var(--lm-iris-soft)] text-[var(--lm-iris)]"
                : "text-[var(--lm-text-secondary)] hover:text-[var(--lm-text-primary)]"
            }`}
            onClick={() => editor.chain().focus().toggleStrike().run()}
            title={t.topic.strike}
            aria-label={t.topic.strike}
          >
            <Strikethrough className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className={`rounded p-1 transition hover:bg-[var(--lm-bg-hover)] ${
              editor.isActive("code")
                ? "bg-[var(--lm-iris-soft)] text-[var(--lm-iris)]"
                : "text-[var(--lm-text-secondary)] hover:text-[var(--lm-text-primary)]"
            }`}
            onClick={() => editor.chain().focus().toggleCode().run()}
            title={t.topic.code}
            aria-label={t.topic.code}
          >
            <Code className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className={`rounded p-1 transition hover:bg-[var(--lm-bg-hover)] ${
              editor.isActive("highlight")
                ? "bg-amber-500/20 text-amber-500"
                : "text-[var(--lm-text-secondary)] hover:text-[var(--lm-text-primary)]"
            }`}
            onClick={() => editor.chain().focus().toggleHighlight({ color: DEFAULT_HIGHLIGHT_HEX8 }).run()}
            title={t.topic.highlight}
            aria-label={t.topic.highlight}
          >
            <Highlighter className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className="rounded p-1 text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
            onClick={() => editor.chain().focus().unsetAllMarks().run()}
            title={t.topic.clearFormatting}
            aria-label={t.topic.clearFormatting}
          >
            <RemoveFormatting className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <EditorContent
        editor={editor}
        className="mindmap-tiptap outline-none"
        style={{
          fontSize,
          fontWeight,
          color: textColor,
          lineHeight: 1.42,
        }}
      />
    </div>
  );
};
