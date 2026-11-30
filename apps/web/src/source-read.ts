export interface SourceReadProgress {
  phase: "reading" | "text" | "pdf";
  completed: number;
  total: number;
}

export interface SourceReadOptions {
  signal?: AbortSignal;
  onProgress?: (progress: SourceReadProgress) => void;
}

/** Stop awaiting browser reads that cannot themselves be interrupted, without using their late results. */
export function waitForSourceRead<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const aborted = () => reject(signal.reason);
    if (signal.aborted) aborted();
    else signal.addEventListener("abort", aborted, { once: true });
    promise.then((value) => {
      signal.removeEventListener("abort", aborted);
      if (signal.aborted) aborted();
      else resolve(value);
    }, (reason) => {
      signal.removeEventListener("abort", aborted);
      reject(reason);
    });
  });
}

export async function yieldSourceRead(signal?: AbortSignal) {
  signal?.throwIfAborted();
  await waitForSourceRead(new Promise<void>((resolve) => setTimeout(resolve, 0)), signal);
  signal?.throwIfAborted();
}

export function reportSourceProgress(options: SourceReadOptions, progress: SourceReadProgress) {
  options.signal?.throwIfAborted();
  options.onProgress?.(progress);
  options.signal?.throwIfAborted();
}
