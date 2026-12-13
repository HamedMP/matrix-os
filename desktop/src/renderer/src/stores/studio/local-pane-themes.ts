import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

/** At most this many pane overrides are kept; setting one past it drops the least recently set. */
export const LOCAL_PANE_THEMES_MAX = 200;

interface LocalPaneThemes {
  /** Session name → theme id, oldest first. */
  overrides: Record<string, string>;
  set(sessionName: string, themeId: string | null): void;
}

/**
 * Pane theme overrides (Figma 19.5) for terminals without a server revision: This computer, SSH and adopted Herdr
 * panes. Hosted terminals keep theirs on the session; these stay on this computer.
 */
export const useLocalPaneThemes = create<LocalPaneThemes>()(persist((set) => ({
  overrides: {},
  set: (sessionName, themeId) => set((state) => {
    const { [sessionName]: _previous, ...rest } = state.overrides;
    if (themeId === null) return { overrides: rest };
    const entries = Object.entries({ ...rest, [sessionName]: themeId });
    return { overrides: Object.fromEntries(entries.slice(-LOCAL_PANE_THEMES_MAX)) };
  }),
}), { name: "matrix.studio.local-pane-themes", storage: createJSONStorage(() => localStorage), partialize: ({ overrides }) => ({ overrides }) }));
