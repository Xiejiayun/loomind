export type LeftPanelMode = "none" | "ai" | "outline";

export interface ResolveInitialLeftPanelOptions {
  readOnly: boolean;
  initialAiPrompt?: string;
  hasInitialAiPayload?: boolean;
  initialLeftPanel?: LeftPanelMode;
  initialRightPanel?: "none" | "ai" | "format";
  viewportWidth?: number;
}

export function resolveInitialLeftPanel({
  readOnly,
  initialAiPrompt,
  hasInitialAiPayload,
  initialLeftPanel,
  initialRightPanel,
  viewportWidth,
}: ResolveInitialLeftPanelOptions): LeftPanelMode {
  if (readOnly) return "none";
  if (initialAiPrompt || hasInitialAiPayload) return "ai";
  if (initialLeftPanel !== undefined) return initialLeftPanel;
  if (initialRightPanel === "ai") return "ai";
  if (initialRightPanel === "none") return "none";
  return viewportWidth === undefined ? "ai" : viewportWidth >= 900 ? "ai" : "none";
}
