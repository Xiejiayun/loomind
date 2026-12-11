/** Publish all received text at most once per frame without dropping any deltas. */
export function createAiMessageBuffer(publish: (text: string) => void) {
  let text = "";
  let pending: string[] = [];
  let frame: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  const clearScheduled = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    if (timer !== undefined) clearTimeout(timer);
    frame = undefined;
    timer = undefined;
  };

  const flush = () => {
    clearScheduled();
    if (disposed || pending.length === 0) return;
    text += pending.join("");
    pending = [];
    publish(text);
  };

  return {
    append(delta: string) {
      if (disposed || !delta) return;
      pending.push(delta);
      if (frame !== undefined) return;
      frame = requestAnimationFrame(flush);
      // Background tabs can suspend animation frames while the network keeps streaming.
      timer = setTimeout(flush, 100);
    },
    dispose() {
      disposed = true;
      clearScheduled();
      pending = [];
    },
  };
}
