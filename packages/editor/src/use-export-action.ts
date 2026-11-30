import { useRef, useState } from "react";
import { PngExportLimitError } from "./canvas/export-raster.js";

/** Share export progress and retry behavior across the dialog and presentation toolbar. */
export function useExportAction() {
  const inFlight = useRef(false);
  const [status, setStatus] = useState<"idle" | "exporting" | "success" | "error">("idle");
  const [imageTooLarge, setImageTooLarge] = useState(false);

  async function runExport(action: () => void | Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setStatus("exporting");
    setImageTooLarge(false);
    try {
      await action();
      setStatus("success");
    } catch (error) {
      setImageTooLarge(error instanceof PngExportLimitError);
      setStatus("error");
    } finally {
      inFlight.current = false;
    }
  }

  return { status, imageTooLarge, runExport };
}
