export type LeftPanelMode = "none" | "ai" | "outline";

export interface ResolveInitialLeftPanelOptions {
  readOnly: boolean;
  initialAiPrompt?: string;
  initialLeftPanel?: LeftPanelMode;
  initialRightPanel?: "none" | "ai" | "format";
  viewportWidth?: number;
}

export function resolveInitialLeftPanel({
  readOnly,
  initialAiPrompt,
  initialLeftPanel,
  initialRightPanel,
  viewportWidth,
}: ResolveInitialLeftPanelOptions): LeftPanelMode {
  if (readOnly) return "none";
  if (initialAiPrompt) return "ai";
  if (initialLeftPanel !== undefined) return initialLeftPanel;
  if (initialRightPanel === "ai") return "ai";
  if (initialRightPanel === "none") return "none";
  return viewportWidth === undefined ? "ai" : viewportWidth >= 900 ? "ai" : "none";
}
