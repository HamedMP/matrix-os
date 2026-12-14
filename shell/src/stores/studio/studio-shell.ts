"use client";

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import {
  DEFAULT_STUDIO_LAYOUT_PREFS, DEFAULT_STUDIO_SHELL_PREFS, resolveStudioViewLaunch, StudioShellPrefsV1Schema,
  type ClientViewMode, type StudioLayoutPrefsV1, type StudioShellPrefsV1,
} from "@matrix-os/contracts/studio";
import { useDesktopMode } from "@/stores/desktop-mode";

export const STUDIO_SHELL_STORAGE_KEY = "matrix.studio.shell.v1";

interface WebStudioViewState {
  scope: string | null;
  active: boolean;
  setScope(scope: string | null): void;
  enter(scope: string): void;
  leave(): void;
}

/** Entry intent belongs to one mounted owner session and never participates in layout hydration. */
export const useWebStudioView = create<WebStudioViewState>()((set, get) => ({
  scope: null,
  active: false,
  setScope: scope => { if (get().scope !== scope) set({ scope, active: false }); },
  enter: scope => { if (get().scope === scope) set({ active: true }); },
  leave: () => { if (get().active) set({ active: false }); },
}));

interface WebStudioShellState {
  lastNonStudioView: StudioShellPrefsV1["lastNonStudioView"];
  layout: StudioLayoutPrefsV1;
  available: boolean;
  setAvailable(available: boolean): void;
  setView(mode: ClientViewMode): void;
  setLayout(patch: Partial<StudioLayoutPrefsV1>): void;
}
export const useWebStudioShell = create<WebStudioShellState>()(
  persist(
    (set, get) => ({
      lastNonStudioView: DEFAULT_STUDIO_SHELL_PREFS.lastNonStudioView,
      layout: DEFAULT_STUDIO_LAYOUT_PREFS,
      available: false,
      setAvailable: (available) => { if (get().available !== available) set({ available }); },
      setView: (requested) => {
        const { id: mode, refused } = resolveStudioViewLaunch(null, requested);
        if (refused || mode === "studio") return;
        useWebStudioView.getState().leave();
        set({ lastNonStudioView: mode });
        useDesktopMode.getState().setMode(mode);
      },
      setLayout: (patch) => set((state) => ({ layout: { ...state.layout, ...patch } })),
    }),
    {
      name: STUDIO_SHELL_STORAGE_KEY,
      storage: createJSONStorage(() => localStorage),
      partialize: (state): StudioShellPrefsV1 => ({ version: 1, active: false, lastNonStudioView: state.lastNonStudioView, layout: state.layout }),
      merge: (persisted, current) => {
        const parsed = StudioShellPrefsV1Schema.safeParse(persisted);
        if (!parsed.success) return current;
        return { ...current, lastNonStudioView: parsed.data.lastNonStudioView, layout: parsed.data.layout ?? DEFAULT_STUDIO_LAYOUT_PREFS };
      },
    },
  ),
);
