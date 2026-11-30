import { useRef, useState } from "react";

/** Share export progress and retry behavior across the dialog and presentation toolbar. */
export function useExportAction() {
  const inFlight = useRef(false);
  const [status, setStatus] = useState<"idle" | "exporting" | "success" | "error">("idle");

  async function runExport(action: () => void | Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setStatus("exporting");
    try {
      await action();
      setStatus("success");
    } catch {
      setStatus("error");
    } finally {
      inFlight.current = false;
    }
  }

  return { status, runExport };
}
