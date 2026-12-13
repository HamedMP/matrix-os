"use client";

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import {
  DEFAULT_STUDIO_LAYOUT_PREFS, resolveStudioViewLaunch, StudioShellPrefsV1Schema,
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

/** Entry intent belongs to the mounted owner session and never participates in layout hydration. */
export const useWebStudioView = create<WebStudioViewState>()((set, get) => ({
  scope: null,
  active: false,
  setScope: (scope) => { if (get().scope !== scope) set({ scope, active: false }); },
  enter: (scope) => { if (get().scope === scope) set({ active: true }); },
  leave: () => { if (get().active) set({ active: false }); },
}));

interface WebStudioShellState {
  layout: StudioLayoutPrefsV1;
  setView(mode: ClientViewMode): void;
  setLayout(patch: Partial<StudioLayoutPrefsV1>): void;
}

/** Read legacy Studio preferences for layout. The Desktop/Canvas store owns ordinary view restore. */
export const useWebStudioShell = create<WebStudioShellState>()(
  persist(
    (set) => ({
      layout: DEFAULT_STUDIO_LAYOUT_PREFS,
      setView: (requested) => {
        const { id: mode, refused } = resolveStudioViewLaunch(null, requested);
        if (refused) {
          console.warn("[studio] view launch refused:", refused);
          return;
        }
        if (mode === "studio") return;
        useDesktopMode.getState().setMode(mode);
        useWebStudioView.getState().leave();
      },
      setLayout: (patch) => set((state) => ({ layout: { ...state.layout, ...patch } })),
    }),
    {
      name: STUDIO_SHELL_STORAGE_KEY,
      storage: createJSONStorage(() => localStorage),
      partialize: (state): StudioShellPrefsV1 => ({
        version: 1, active: false, lastNonStudioView: useDesktopMode.getState().mode, layout: state.layout,
      }),
      merge: (persisted, current) => {
        const parsed = StudioShellPrefsV1Schema.safeParse(persisted);
        if (!parsed.success) return current;
        return { ...current, layout: parsed.data.layout ?? DEFAULT_STUDIO_LAYOUT_PREFS };
      },
    },
  ),
);
