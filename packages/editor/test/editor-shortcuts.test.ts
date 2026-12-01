import { describe, expect, it } from "vitest";
import {
  isEditableShortcutTarget,
  resolveEditorGlobalShortcut,
  type EditorShortcutContext,
  type EditorShortcutEventLike,
} from "../src/chrome/editor-shortcuts.js";

const DEFAULT_CTX: EditorShortcutContext = {
  zenMode: false,
  readOnly: false,
  viewMode: "canvas",
};

function keyEvent(overrides: Partial<EditorShortcutEventLike> = {}): EditorShortcutEventLike {
  return {
    key: "",
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    defaultPrevented: false,
    isComposing: false,
    target: null,
    ...overrides,
  };
}

describe("editor global shortcuts", () => {
  it("detects inputs, textareas, selects, and contenteditable targets as editable", () => {
    expect(isEditableShortcutTarget(null)).toBe(false);
    expect(isEditableShortcutTarget({ tagName: "DIV", isContentEditable: false } as unknown as EventTarget)).toBe(false);
    expect(isEditableShortcutTarget({ tagName: "INPUT" } as unknown as EventTarget)).toBe(true);
    expect(isEditableShortcutTarget({ tagName: "textarea" } as unknown as EventTarget)).toBe(true);
    expect(isEditableShortcutTarget({ tagName: "SELECT" } as unknown as EventTarget)).toBe(true);
    expect(isEditableShortcutTarget({ tagName: "DIV", isContentEditable: true } as unknown as EventTarget)).toBe(true);
    expect(
      isEditableShortcutTarget({
        tagName: "SPAN",
        getAttribute: () => null,
        closest: () => ({}),
      } as unknown as EventTarget),
    ).toBe(true);
  });

  it("does not hijack Cmd/Ctrl+I or Cmd/Ctrl+O while editing text or rich-text nodes", () => {
    const richTextNode = { tagName: "DIV", isContentEditable: true } as unknown as EventTarget;
    const inputNode = { tagName: "INPUT" } as unknown as EventTarget;

    expect(resolveEditorGlobalShortcut(keyEvent({ key: "i", metaKey: true, target: richTextNode }), DEFAULT_CTX)).toBeNull();
    expect(resolveEditorGlobalShortcut(keyEvent({ key: "i", ctrlKey: true, target: inputNode }), DEFAULT_CTX)).toBeNull();
    expect(resolveEditorGlobalShortcut(keyEvent({ key: "o", metaKey: true, target: richTextNode }), DEFAULT_CTX)).toBeNull();
    expect(resolveEditorGlobalShortcut(keyEvent({ key: "i", metaKey: true, defaultPrevented: true }), DEFAULT_CTX)).toBeNull();
    expect(resolveEditorGlobalShortcut(keyEvent({ key: "i", metaKey: true, isComposing: true }), DEFAULT_CTX)).toBeNull();
  });

  it("still toggles panels on canvas and preserves find/replace/AI/zen shortcuts", () => {
    const canvasDiv = { tagName: "DIV", isContentEditable: false } as unknown as EventTarget;
    const inputNode = { tagName: "INPUT" } as unknown as EventTarget;

    expect(resolveEditorGlobalShortcut(keyEvent({ key: "i", metaKey: true, target: canvasDiv }), DEFAULT_CTX)).toBe("toggle-format");
    expect(resolveEditorGlobalShortcut(keyEvent({ key: "o", ctrlKey: true, target: canvasDiv }), DEFAULT_CTX)).toBe("toggle-outline");
    expect(resolveEditorGlobalShortcut(keyEvent({ key: "i", metaKey: true, target: canvasDiv }), { ...DEFAULT_CTX, viewMode: "outline" })).toBeNull();
    expect(resolveEditorGlobalShortcut(keyEvent({ key: "i", metaKey: true, target: canvasDiv }), { ...DEFAULT_CTX, readOnly: true })).toBeNull();

    expect(resolveEditorGlobalShortcut(keyEvent({ key: "f", metaKey: true, target: inputNode }), DEFAULT_CTX)).toBe("find");
    expect(resolveEditorGlobalShortcut(keyEvent({ key: "h", ctrlKey: true, target: inputNode }), DEFAULT_CTX)).toBe("replace");
    expect(resolveEditorGlobalShortcut(keyEvent({ key: "j", metaKey: true, target: inputNode }), DEFAULT_CTX)).toBe("toggle-ai");
    expect(resolveEditorGlobalShortcut(keyEvent({ key: "Escape" }), { ...DEFAULT_CTX, zenMode: true })).toBe("exit-zen");
    expect(resolveEditorGlobalShortcut(keyEvent({ key: "Escape" }), { ...DEFAULT_CTX, zenMode: true, hasTopmostOverlay: true })).toBeNull();
    expect(resolveEditorGlobalShortcut(keyEvent({ key: "f", metaKey: true }), { ...DEFAULT_CTX, pitchMode: true })).toBeNull();
    expect(resolveEditorGlobalShortcut(keyEvent({ key: "Escape" }), { ...DEFAULT_CTX, zenMode: true, pitchMode: true })).toBeNull();
  });
});
