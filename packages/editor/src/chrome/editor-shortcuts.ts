export type EditorGlobalShortcut =
  | "exit-zen"
  | "find"
  | "replace"
  | "toggle-ai"
  | "toggle-outline"
  | "toggle-format";

export interface EditorShortcutEventLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  defaultPrevented?: boolean;
  isComposing?: boolean;
  target: EventTarget | null;
}

export interface EditorShortcutContext {
  zenMode: boolean;
  readOnly: boolean;
  viewMode: "canvas" | "outline";
  pitchMode?: boolean;
  hasTopmostOverlay?: boolean;
}

export function isEditableShortcutTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    getAttribute?: (name: string) => string | null;
    closest?: (selector: string) => unknown;
  };
  const tag = el.tagName?.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (typeof el.isContentEditable === "boolean") return el.isContentEditable;
  const attr = el.getAttribute?.("contenteditable");
  if (attr === "" || attr === "true" || attr === "plaintext-only") return true;
  return Boolean(
    el.closest?.('[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]'),
  );
}

export function resolveEditorGlobalShortcut(
  event: EditorShortcutEventLike,
  ctx: EditorShortcutContext,
): EditorGlobalShortcut | null {
  if (event.defaultPrevented || event.isComposing || ctx.pitchMode) return null;
  if (event.key === "Escape" && ctx.zenMode && !ctx.hasTopmostOverlay) return "exit-zen";

  if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return null;
  const key = event.key.toLowerCase();

  if (key === "f") return "find";
  if (key === "h" && !ctx.readOnly) return "replace";
  if (key === "j" && !ctx.readOnly) return "toggle-ai";

  if (isEditableShortcutTarget(event.target)) return null;
  if (key === "o") return "toggle-outline";
  if (key === "i" && !ctx.readOnly && ctx.viewMode === "canvas") return "toggle-format";
  return null;
}
