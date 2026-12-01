import { hex8ToCss, type LayoutNode, type PeerPresence } from "@loomind/core";

export interface SelectionOverlaySpec {
  kind: "selected" | "search-active" | "search-match" | "remote-peer";
  inset: number;
  borderRadius: number;
  border: string;
  boxShadow: string;
  backgroundColor?: string;
}

export interface SelectionVisualInput {
  layoutNode: Pick<LayoutNode, "shape" | "cornerRadius" | "underlineMode" | "fillColor">;
  selected: boolean;
  editing: boolean;
  isDarkCanvas: boolean;
  searchHighlight?: "match" | "active";
  remotePeer?: Pick<PeerPresence, "color">;
}

function overlayGeometry(
  layoutNode: Pick<LayoutNode, "shape" | "cornerRadius" | "underlineMode">,
  outerInset: number,
): Pick<SelectionOverlaySpec, "inset" | "borderRadius"> {
  const isSvgShape = ["diamond", "hexagon", "cloud"].includes(layoutNode.shape);
  if (layoutNode.underlineMode || isSvgShape) return { inset: outerInset, borderRadius: 8 };
  // CSS card outlines share the same border box as connector endpoints. Expanding
  // the outline would leave a visible connector segment inside the highlight.
  return { inset: 0, borderRadius: layoutNode.cornerRadius };
}

/**
 * Computes dedicated overlay ring styles for selected, search-matched, and remote-peer
 * focused topic cards. Rendering on an overlay avoids CSS `box-shadow` / `border-radius`
 * collisions with card elevation shadows, neon glows, underline mode, and SVG shapes.
 */
export function computeSelectionOverlay(input: SelectionVisualInput): SelectionOverlaySpec | null {
  const { layoutNode, selected, editing, isDarkCanvas, searchHighlight, remotePeer } = input;
  const isTransparentFill = layoutNode.fillColor.toUpperCase().endsWith("00");
  const isFrameless = layoutNode.underlineMode || isTransparentFill;

  const geometry = overlayGeometry(layoutNode, isFrameless ? -4 : -3);

  if (selected) {
    const stroke = isDarkCanvas ? "#60A5FA" : "#2563EB";
    const halo = editing
      ? isDarkCanvas
        ? "0 0 0 3px rgba(96, 165, 250, 0.22)"
        : "0 0 0 3px rgba(37, 99, 235, 0.16)"
      : isDarkCanvas
        ? "0 0 0 4px rgba(96, 165, 250, 0.30), 0 0 16px rgba(59, 130, 246, 0.24)"
        : "0 0 0 4px rgba(37, 99, 235, 0.18), 0 4px 12px rgba(37, 99, 235, 0.12)";
    const tint = isFrameless
      ? isDarkCanvas
        ? "rgba(96, 165, 250, 0.14)"
        : "rgba(37, 99, 235, 0.08)"
      : undefined;

    return {
      kind: "selected",
      ...geometry,
      border: `2.5px solid ${stroke}`,
      boxShadow: halo,
      backgroundColor: tint,
    };
  }

  if (searchHighlight === "active") {
    return {
      kind: "search-active",
      ...geometry,
      border: "2.5px solid #F59E0B",
      boxShadow: isDarkCanvas
        ? "0 0 0 4px rgba(245, 158, 11, 0.32)"
        : "0 0 0 4px rgba(245, 158, 11, 0.22)",
      backgroundColor: isFrameless ? "rgba(245, 158, 11, 0.12)" : undefined,
    };
  }

  if (searchHighlight === "match") {
    return {
      kind: "search-match",
      ...overlayGeometry(layoutNode, -3),
      border: "2px solid rgba(245, 158, 11, 0.78)",
      boxShadow: "0 0 0 2px rgba(245, 158, 11, 0.16)",
      backgroundColor: isFrameless ? "rgba(245, 158, 11, 0.08)" : undefined,
    };
  }

  if (remotePeer) {
    const peerCss = hex8ToCss(remotePeer.color);
    return {
      kind: "remote-peer",
      ...overlayGeometry(layoutNode, -3),
      border: `2px solid ${peerCss}`,
      boxShadow: `0 0 0 2px color-mix(in srgb, ${peerCss} 22%, transparent)`,
    };
  }

  return null;
}

export function computeHoverOverlayGeometry(
  layoutNode: Pick<LayoutNode, "shape" | "cornerRadius" | "underlineMode">,
): Pick<SelectionOverlaySpec, "inset" | "borderRadius"> {
  return overlayGeometry(layoutNode, -2);
}
