"use client";

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import {
  DEFAULT_STUDIO_LAYOUT_PREFS, DEFAULT_STUDIO_SHELL_PREFS, resolveStudioViewLaunch, StudioShellPrefsV1Schema,
  type ClientViewMode, type StudioLayoutPrefsV1, type StudioShellPrefsV1,
} from "@matrix-os/contracts/studio";
import { useDesktopMode } from "@/stores/desktop-mode";

export const STUDIO_SHELL_STORAGE_KEY = "matrix.studio.shell.v1";

/**
 * Whether a view choice was saved before this page loaded. Read once here, before the store writes
 * anything (persist rewrites the key on any change). New Studio v2 users land in Studio (Hamed, 2026-12-08).
 */
let noSavedChoice = readNoSavedChoice();
function readNoSavedChoice(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(STUDIO_SHELL_STORAGE_KEY) === null;
  } catch (error: unknown) {
    // Storage blocked (privacy mode): treat as a saved choice, so nothing is forced.
    console.warn("[studio] view choice unreadable:", error instanceof Error ? error.name : "UnknownError");
    return false;
  }
}

/** True once per page for a user with no saved view choice; consumed by the first call. */
export function takeNoSavedViewChoice(): boolean {
  const value = noSavedChoice;
  noSavedChoice = false;
  return value;
}

/** Test helper: re-read localStorage as a fresh page load would. */
export function resetNoSavedViewChoiceForTests(): void {
  noSavedChoice = readNoSavedChoice();
}

interface WebStudioShellState {
  active: boolean;
  lastNonStudioView: StudioShellPrefsV1["lastNonStudioView"];
  layout: StudioLayoutPrefsV1;
  /** Studio flags resolved on (not persisted): the launcher lists Studio only then. */
  available: boolean;
  setAvailable(available: boolean): void;
  setView(mode: ClientViewMode): void;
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
      setAvailable: (available) => { if (get().available !== available) set({ available }); },
      setView: (requested) => {
        // Every launch passes the view gate: an unregistered or not-allowed id falls back to Studio.
        const { id: mode, refused } = resolveStudioViewLaunch(null, requested);
        if (refused) console.warn("[studio] view launch refused:", refused);
        if (mode === "studio") {
          if (!get().active) set({ active: true });
          return;
        }
        set({ active: false, lastNonStudioView: mode });
        useDesktopMode.getState().setMode(mode);
      },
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
