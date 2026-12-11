import { getPitchGroundedTextEntries, type PitchSlideV2, type PresentationThemeSpec } from "@loomind/core";

function color(hex: string): [number, number, number, number] {
  const value = hex.replace(/^#/, "");
  return [0, 2, 4].map(index => parseInt(value.slice(index, index + 2), 16) / 255)
    .concat(value.length === 8 ? parseInt(value.slice(6, 8), 16) / 255 : 1) as [number, number, number, number];
}

function over(front: number[], back: number[]): number[] {
  return front.slice(0, 3).map((channel, index) => channel * front[3] + back[index] * (1 - front[3]));
}

function luminance(rgb: number[]): number {
  const linear = rgb.map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
}

/** PPTX fills do not accept CSS alpha; match the browser's composite surface. */
export function denseSurfaceHex(theme: PresentationThemeSpec, surface: string): string {
  return over(color(surface), color(theme.bgCanvas))
    .map(channel => Math.round(channel * 255).toString(16).padStart(2, "0")).join("").toUpperCase();
}

/** Use the actual card/cell surface, including a custom accent tint. */
export function denseWarningInk(theme: PresentationThemeSpec, surface: string): string {
  const background = over(color(surface), color(theme.bgCanvas));
  const backgroundLuminance = luminance(background);
  const contrast = (candidate: string) => {
    const foreground = luminance(over(color(candidate), background));
    return (Math.max(foreground, backgroundLuminance) + 0.05) / (Math.min(foreground, backgroundLuminance) + 0.05);
  };
  for (const candidate of [theme.semanticWarn, "#78350FFF", "#FDE68AFF"]) {
    if (contrast(candidate) >= 4.5) return candidate.slice(0, 7);
  }
  return contrast("#0F172AFF") >= contrast("#FFFFFFFF") ? "#0F172A" : "#FFFFFF";
}

/** Shared diagnostics; body slots use raw block/item ordinals, not persisted IDs. */
export function denseSlotName(blockIndex: number | string, sourceIndex: number | string, field: string): string {
  return `pitch:${blockIndex}:${sourceIndex}:${field}`;
}

export function pitchCitationNumbers(slide: PitchSlideV2): Map<string, number> {
  const numbers = new Map<string, number>();
  for (const { grounded } of getPitchGroundedTextEntries(slide)) for (const ref of grounded.sourceRefs) {
    if (!numbers.has(ref.topicId)) numbers.set(ref.topicId, numbers.size + 1);
  }
  return numbers;
}
