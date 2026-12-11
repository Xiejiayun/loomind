import { lazy, type ComponentType } from "react";

const RELOAD_STAMP_KEY = "loomind:chunk-reload-at";
const RELOAD_COOLDOWN_MS = 15_000;

const DYNAMIC_IMPORT_ERROR_PATTERNS = [
  /Failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /Importing a module script failed/i,
  /Unable to preload CSS for/i,
  /Loading chunk [\w-]+ failed/i,
  /Loading CSS chunk [\w-]+ failed/i,
];

export function isStaleChunkError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === "object" && "name" in error && error.name === "ChunkLoadError") {
    return true;
  }
  const message =
    typeof error === "string"
      ? error
      : error instanceof Error
        ? error.message
        : typeof error === "object" && "message" in error && typeof error.message === "string"
          ? error.message
          : "";
  return DYNAMIC_IMPORT_ERROR_PATTERNS.some((pattern) => pattern.test(message));
}

export interface ChunkReloadDeps {
  now?: () => number;
  storage?: Pick<Storage, "getItem" | "setItem"> | null;
  reload?: () => void;
}

/**
 * Triggers a single guarded page reload when a dynamic module chunk fails to load
 * (typically after a new production deployment replaces hashed `/assets/*.js` chunks
 * while an older browser tab is still open).
 *
 * Returns `true` if a reload was initiated, or `false` if a reload already occurred
 * within the cooldown window (preventing infinite reload loops on offline / broken networks).
 */
export function attemptChunkReload(deps: ChunkReloadDeps = {}): boolean {
  const now = deps.now ? deps.now() : Date.now();
  const storage =
    deps.storage !== undefined
      ? deps.storage
      : typeof window !== "undefined"
        ? (() => {
            try {
              return window.sessionStorage;
            } catch {
              return null;
            }
          })()
        : null;
  const reload =
    deps.reload ??
    (typeof window !== "undefined" ? () => window.location.reload() : undefined);

  if (!reload) return false;
  if (!storage) {
    // If sessionStorage is unavailable (e.g. strict privacy mode), refuse automatic reload
    // so we can never enter an unguarded infinite reload loop.
    return false;
  }

  try {
    const raw = storage.getItem(RELOAD_STAMP_KEY);
    const lastReloadAt = raw ? Number(raw) : Number.NaN;
    if (Number.isFinite(lastReloadAt) && now - lastReloadAt >= 0 && now - lastReloadAt < RELOAD_COOLDOWN_MS) {
      return false;
    }
    storage.setItem(RELOAD_STAMP_KEY, String(now));
  } catch {
    return false;
  }

  reload();
  return true;
}

/**
 * Wraps a dynamic `import()` so that if it fails with a stale chunk error, we attempt a
 * single guarded page reload (leaving the promise pending briefly if reload started so
 * the fallback UI does not flash before navigation) or rethrow when reload is suppressed.
 */
export function importWithChunkRecovery<T>(
  loader: () => Promise<T>,
  deps?: ChunkReloadDeps,
): Promise<T> {
  return loader().catch((error: unknown) => {
    if (isStaleChunkError(error) && attemptChunkReload(deps)) {
      return new Promise<T>(() => {});
    }
    throw error;
  });
}

/**
 * Drop-in replacement for `React.lazy` in the web app that automatically recovers from
 * stale deployment chunks with a single guarded page reload.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyWithChunkRecovery<T extends ComponentType<any>>(
  loader: () => Promise<{ default: T }>,
) {
  return lazy(() => importWithChunkRecovery(loader));
}

export interface VitePreloadErrorEvent extends Event {
  payload?: unknown;
}

/**
 * Installs a Vite `vite:preloadError` listener that automatically reloads the page once
 * when a hashed chunk or preloaded CSS asset fails to fetch (e.g. after a deployment).
 */
export function installChunkRecoveryListener(
  target: Pick<EventTarget, "addEventListener" | "removeEventListener"> | undefined =
    typeof window !== "undefined" ? window : undefined,
  deps: ChunkReloadDeps = {},
): () => void {
  if (!target) return () => {};

  const onPreloadError = (event: Event) => {
    const preloadEvent = event as VitePreloadErrorEvent;
    const payload = preloadEvent.payload;
    if (payload !== undefined && !isStaleChunkError(payload)) {
      return;
    }
    // Note: intentionally do NOT call `event.preventDefault()`, because Vite's
    // preload helper resolves to `undefined` when defaultPrevented is true (which
    // would turn a chunk load failure into a confusing TypeError like "Cannot
    // destructure property of undefined" before navigation completes).
    attemptChunkReload(deps);
  };

  target.addEventListener("vite:preloadError", onPreloadError);
  return () => {
    target.removeEventListener("vite:preloadError", onPreloadError);
  };
}
