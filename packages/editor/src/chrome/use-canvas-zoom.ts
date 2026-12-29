import type { RefObject } from "react";
import type { LayoutBox } from "@loomind/core";
import { computeFitCameraForBounds, resetZoomCentered, stepZoomCamera } from "../canvas/viewport-camera.js";
import { useCanvasViewport, useMindmapStoreApi } from "../context.js";

export function useCanvasZoom(bounds: LayoutBox, viewportRef?: RefObject<HTMLDivElement | null>) {
  const storeApi = useMindmapStoreApi();
  const { dockInset, userMovedCameraRef } = useCanvasViewport();

  return (action: "in" | "out" | "fit" | "reset") => {
    const rect = viewportRef?.current?.getBoundingClientRect();
    const width = rect?.width || window.innerWidth;
    const height = rect?.height || window.innerHeight;
    const { camera, setCamera } = storeApi.getState();
    userMovedCameraRef.current = action !== "fit";
    if (action === "fit") setCamera(computeFitCameraForBounds(bounds, width, height - dockInset));
    else if (action === "reset") setCamera(resetZoomCentered(camera, width, height));
    else setCamera(stepZoomCamera(camera, action, width, height));
  };
}
