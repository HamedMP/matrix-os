"use client";

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { DEFAULT_FIRST_RUN_STATE, FirstRunStateV1Schema, type FirstRunStateV1 } from "@matrix-os/contracts/studio";

export const WEB_FIRST_RUN_STORAGE_KEY = "matrix.studio.first-run.v1";

type Fact = FirstRunStateV1["facts"][number];

interface WebFirstRunState {
  facts: FirstRunStateV1["facts"];
  /** Checklist facts are recorded only from observed events (R38), never from a click on the item. */
  observe(fact: Fact): void;
}

/**
 * Web Studio's setup-checklist facts (Electron keeps the same `FirstRunStateV1` in its state file).
 * `localStorage` key `matrix.studio.first-run.v1`; a corrupt value falls back to no facts.
 */
export const useWebFirstRun = create<WebFirstRunState>()(
  persist(
    (set, get) => ({
      facts: DEFAULT_FIRST_RUN_STATE.facts,
      observe: (fact) => {
        if (get().facts.includes(fact)) return;
        set({ facts: [...get().facts, fact] });
      },
    }),
    {
      name: WEB_FIRST_RUN_STORAGE_KEY,
      storage: createJSONStorage(() => localStorage),
      partialize: (state): FirstRunStateV1 => ({ ...DEFAULT_FIRST_RUN_STATE, facts: state.facts }),
      merge: (persisted, current) => {
        const parsed = FirstRunStateV1Schema.safeParse(persisted);
        return parsed.success ? { ...current, facts: parsed.data.facts } : current;
      },
    },
  ),
);
