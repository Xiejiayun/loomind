export interface KeyboardCompositionEventLike {
  keyCode?: number;
  isComposing?: boolean;
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
}

export function isImeComposingEvent(
  event: KeyboardCompositionEventLike,
  composingFlag = false,
): boolean {
  return Boolean(
    composingFlag ||
      event.isComposing ||
      event.nativeEvent?.isComposing ||
      event.keyCode === 229 ||
      event.nativeEvent?.keyCode === 229,
  );
}

export function parseLabelsInput(raw: string): string[] {
  return raw
    .split(/[,，]/)
    .map((label) => label.trim())
    .filter(Boolean);
}

export function formatLabelsInput(labels?: readonly string[]): string {
  return (labels ?? []).join(", ");
}

export function labelsEqual(a?: readonly string[], b?: readonly string[]): boolean {
  const left = a ?? [];
  const right = b ?? [];
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}
