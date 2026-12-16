/**
 * Which view the board shows (spec 2797 → Today's Matrix, rebuilt with
 * views). The space's home by default; the system button can open a built-in
 * view (Chats, Settings) and go back home. Kept in memory: a reload shows home.
 */
import { create } from "zustand";

export type BuiltinView = "chats" | "settings";

export interface OpenViewState {
  /** The open built-in view, or null for the space's home. */
  opened: { viewId: string; builtin: BuiltinView } | null;
  open(viewId: string, builtin: BuiltinView): void;
  home(): void;
}

export const useOpenView = create<OpenViewState>((set) => ({
  opened: null,
  open: (viewId, builtin) => set({ opened: { viewId, builtin } }),
  home: () => set({ opened: null }),
}));
