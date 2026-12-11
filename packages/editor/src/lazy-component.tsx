import React, { useEffect, useState } from "react";

const CHUNK_LOAD_ERROR_PATTERNS = [
  /Failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /Importing a module script failed/i,
  /Unable to preload CSS for/i,
  /Loading chunk [\w-]+ failed/i,
  /Loading CSS chunk [\w-]+ failed/i,
];

export function isDynamicImportError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === "object") {
    const name = "name" in error && typeof error.name === "string" ? error.name : "";
    if (name === "ChunkLoadError") return true;
  }
  const message =
    typeof error === "string"
      ? error
      : error instanceof Error
        ? error.message
        : typeof error === "object" && "message" in error && typeof error.message === "string"
          ? error.message
          : "";
  return CHUNK_LOAD_ERROR_PATTERNS.some((pattern) => pattern.test(message));
}

export interface RetryableLazyOptions<P> {
  /** Optional fallback UI rendered while the chunk is still loading */
  loadingFallback?: React.ReactNode;
  /** Optional hook called when a load fails (e.g. before throwing to an error boundary) */
  onLoadError?: (error: Error, isChunkError: boolean) => void;
  /** Force a displayName for React DevTools */
  displayName?: string;
  /** Type helper unused at runtime */
  _props?: P;
}

/**
 * Creates a lazy-loaded React component wrapper that does NOT permanently memoize
 * rejected module promises (unlike `React.lazy`). If a transient network error or
 * deployment rollover causes `import()` to fail, subsequent renders or error-boundary
 * retries invoke the loader cleanly rather than re-throwing the stale rejection.
 */
export function createRetryableLazy<P extends object>(
  loader: () => Promise<React.ComponentType<P>>,
  options?: Omit<RetryableLazyOptions<P>, "_props">,
): React.FC<P> & { preload: () => Promise<React.ComponentType<P> | null>; resetCache: () => void } {
  let cached: React.ComponentType<P> | null = null;
  let inflight: Promise<React.ComponentType<P>> | null = null;

  const load = (): Promise<React.ComponentType<P>> => {
    if (cached) return Promise.resolve(cached);
    inflight ??= loader()
      .then((Comp) => {
        cached = Comp;
        inflight = null;
        return Comp;
      })
      .catch((err) => {
        inflight = null;
        throw err;
      });
    return inflight;
  };

  const RetryableLazyComponent: React.FC<P> = (props) => {
    const [Comp, setComp] = useState<React.ComponentType<P> | null>(() => cached);
    const [error, setError] = useState<Error | null>(null);

    useEffect(() => {
      if (cached) {
        setComp(() => cached);
        setError(null);
        return;
      }
      let active = true;
      void load()
        .then((loaded) => {
          if (active) {
            setComp(() => loaded);
            setError(null);
          }
        })
        .catch((reason: unknown) => {
          if (!active) return;
          const err = reason instanceof Error ? reason : new Error(String(reason));
          options?.onLoadError?.(err, isDynamicImportError(err));
          setError(err);
        });
      return () => {
        active = false;
      };
    }, []);

    if (error) {
      throw error;
    }
    if (!Comp) {
      return <>{options?.loadingFallback ?? null}</>;
    }
    return <Comp {...props} />;
  };

  RetryableLazyComponent.displayName = options?.displayName ?? "RetryableLazy";

  const exported = RetryableLazyComponent as React.FC<P> & {
    preload: () => Promise<React.ComponentType<P> | null>;
    resetCache: () => void;
  };
  exported.preload = () => load().catch(() => null);
  exported.resetCache = () => {
    cached = null;
    inflight = null;
  };
  return exported;
}
