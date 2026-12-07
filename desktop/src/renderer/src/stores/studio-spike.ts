// SPIKE (ENG-732, spec 2770): throwaway toggle for the Studio prototype.
// Not the final OS view contract; remembered locally per renderer.
import { create } from "zustand";

const KEY = "matrix.studio-spike.v0";

function readEnabled(): boolean {
  try {
    return window.localStorage.getItem(KEY) === "1";
  } catch (error) {
    console.warn("[studio-spike] read failed:", error instanceof Error ? error.name : "UnknownError");
    return false;
  }
}

export const useStudioSpike = create<{ enabled: boolean; setEnabled(enabled: boolean): void }>()((set) => ({
  enabled: readEnabled(),
  setEnabled: (enabled) => {
    set({ enabled });
    try {
      window.localStorage.setItem(KEY, enabled ? "1" : "0");
    } catch (error) {
      console.warn("[studio-spike] write failed:", error instanceof Error ? error.name : "UnknownError");
    }
  },
}));
