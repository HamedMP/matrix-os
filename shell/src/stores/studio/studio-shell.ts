"use client";

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import {
  DEFAULT_STUDIO_LAYOUT_PREFS, DEFAULT_STUDIO_SHELL_PREFS, StudioShellPrefsV1Schema,
  type ClientViewMode, type StudioLayoutPrefsV1, type StudioShellPrefsV1,
} from "@matrix-os/contracts/studio";
import { useDesktopMode } from "@/stores/desktop-mode";
import { useWindowManager } from "@/hooks/useWindowManager";

/**
 * A view switch unmounts every surface, and a setup Terminal (ephemeral) ends its server tabs on unmount.
 * So a switch while one is open waits for the user to confirm (Greptile #4105).
 */
export function hasRunningSetupTerminal(): boolean {
  return useWindowManager.getState().windows.some((w) => w.path.startsWith("__terminal__") && w.terminalPersistence === "ephemeral");
}

export const STUDIO_SHELL_STORAGE_KEY = "matrix.studio.shell.v1";

interface WebStudioShellState {
  active: boolean;
  lastNonStudioView: StudioShellPrefsV1["lastNonStudioView"];
  layout: StudioLayoutPrefsV1;
  /** Studio flags resolved on (not persisted): the launcher lists Studio only then. */
  available: boolean;
  setAvailable(available: boolean): void;
  /** A switch waiting for the user to confirm closing a running setup Terminal (not persisted). */
  pendingView: ClientViewMode | null;
  setView(mode: ClientViewMode, options?: { force?: boolean }): void;
  cancelPendingView(): void;
  setLayout(patch: Partial<StudioLayoutPrefsV1>): void;
}

/**
 * Web Desktop / Web Canvas Studio prefs (spec 2781 §5): `localStorage` key `matrix.studio.shell.v1`, the
 * same schema as Electron's `studioShell`. The `desktop-mode` store keeps only Desktop/Canvas, so a
 * persisted Studio never reaches `normalizeOsViewMode` (which would drop it).
 */
export const useWebStudioShell = create<WebStudioShellState>()(
  persist(
    (set, get) => ({
      active: DEFAULT_STUDIO_SHELL_PREFS.active,
      lastNonStudioView: DEFAULT_STUDIO_SHELL_PREFS.lastNonStudioView,
      layout: DEFAULT_STUDIO_LAYOUT_PREFS,
      available: false,
      pendingView: null,
      setAvailable: (available) => { if (get().available !== available) set({ available }); },
      setView: (mode, options) => {
        const switchesPresentation = (mode === "studio") !== get().active;
        if (switchesPresentation && !options?.force && hasRunningSetupTerminal()) {
          set({ pendingView: mode });
          return;
        }
        if (get().pendingView !== null) set({ pendingView: null });
        if (mode === "studio") {
          if (!get().active) set({ active: true });
          return;
        }
        set({ active: false, lastNonStudioView: mode });
        useDesktopMode.getState().setMode(mode);
      },
      cancelPendingView: () => set({ pendingView: null }),
      setLayout: (patch) => set((state) => ({ layout: { ...state.layout, ...patch } })),
    }),
    {
      name: STUDIO_SHELL_STORAGE_KEY,
      storage: createJSONStorage(() => localStorage),
      partialize: (state): StudioShellPrefsV1 => ({ version: 1, active: state.active, lastNonStudioView: state.lastNonStudioView, layout: state.layout }),
      merge: (persisted, current) => {
        const parsed = StudioShellPrefsV1Schema.safeParse(persisted);
        if (!parsed.success) return current;
        return { ...current, active: parsed.data.active, lastNonStudioView: parsed.data.lastNonStudioView, layout: parsed.data.layout ?? DEFAULT_STUDIO_LAYOUT_PREFS };
      },
    },
  ),
);
