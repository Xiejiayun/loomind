import {
  LocalImmerSyncAdapter,
  type MindmapCommand,
  type MindmapDocument,
  type SyncAdapter,
} from "@loomind/core";

const READ_ONLY_ALLOWED_COMMANDS = new Set<MindmapCommand["type"]>([
  "sheet/switch",
  "topic/toggleCollapse",
]);

export function isReadOnlyAllowedCommand(cmd: MindmapCommand): boolean {
  return READ_ONLY_ALLOWED_COMMANDS.has(cmd.type);
}

/**
 * Wraps an adapter at the editor boundary so dynamic `readOnly` toggles block
 * mutating commands while preserving view-only navigation (sheet switch & collapse).
 */
export function createReadOnlyGuardAdapter(
  source: MindmapDocument | SyncAdapter,
  isReadOnly: () => boolean,
): SyncAdapter {
  const inner: SyncAdapter =
    "applyCommand" in source ? source : new LocalImmerSyncAdapter(source);

  return {
    getDocument: () => inner.getDocument(),
    subscribe: (listener) => inner.subscribe(listener),
    applyCommand: (cmd, options) => {
      if (isReadOnly() && !isReadOnlyAllowedCommand(cmd)) return undefined;
      return inner.applyCommand(cmd, options);
    },
    replaceDocument: (doc) => {
      if (isReadOnly()) return;
      inner.replaceDocument(doc);
    },
    undo: () => {
      if (isReadOnly()) return;
      inner.undo();
    },
    redo: () => {
      if (isReadOnly()) return;
      inner.redo();
    },
    canUndo: () => (isReadOnly() ? false : inner.canUndo()),
    canRedo: () => (isReadOnly() ? false : inner.canRedo()),
  };
}
