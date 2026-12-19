import type { LoroSyncAdapter } from "@mindmap/core/loro";

type LoroState = { ctor: typeof LoroSyncAdapter | null; loaded: boolean };

let state: LoroState = { ctor: null, loaded: false };
let loading: Promise<LoroState> | undefined;

export function getLoroState(): LoroState {
  return state;
}

export function loadLoroAdapter(): Promise<LoroState> {
  loading ??= import("@mindmap/core/loro")
    .then(module => module.LoroSyncAdapter, () => null)
    .then(ctor => {
      state = { ctor, loaded: true };
      return state;
    });
  return loading;
}
