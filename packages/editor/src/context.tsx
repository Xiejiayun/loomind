import { createContext, useContext, useLayoutEffect } from "react";
import { useStore, type StoreApi } from "zustand";
import type { MindmapStoreState } from "@loomind/core";

export const MindmapStoreContext = createContext<StoreApi<MindmapStoreState> | null>(null);
export const InlineEditWarningContext = createContext(false);

export function PendingInlineEdit() {
  const enabled = useContext(InlineEditWarningContext);
  useLayoutEffect(() => {
    if (!enabled) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [enabled]);
  return null;
}

export function useMindmapStoreApi(): StoreApi<MindmapStoreState> {
  const store = useContext(MindmapStoreContext);
  if (!store) throw new Error("useMindmapStoreApi must be used inside MindmapEditor");
  return store;
}

export function useMindmapStore<T>(selector: (state: MindmapStoreState) => T): T {
  const store = useMindmapStoreApi();
  return useStore(store, selector);
}
