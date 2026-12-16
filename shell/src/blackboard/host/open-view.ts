/**
 * Which view the board shows (spec 2797 → Today's Matrix, rebuilt with views;
 * Actions). The space's home by default; the system button opens a built-in
 * view (Chats, Settings) and a block's `view.open` opens another view of the
 * owner's space. Each open remembers where it came from, so `view.back` goes
 * back one step (to home at the bottom) and Home leaves them all. Kept in
 * memory: a reload shows home.
 */
import { create } from "zustand";

export type BuiltinView = "chats" | "settings";

export interface OpenedView {
  viewId: string;
  /** Set when the system button opened one of the built-in views. */
  builtin?: BuiltinView;
}

/** Steps `view.back` can take; the oldest go first. */
export const MAX_BACK_STEPS = 20;

export interface OpenViewState {
  /** The open view, or null for the space's home. */
  opened: OpenedView | null;
  /** Where each open came from, oldest first; null is home. */
  trail: Array<OpenedView | null>;
  open(viewId: string, builtin?: BuiltinView): void;
  back(): void;
  home(): void;
}

export const useOpenView = create<OpenViewState>((set) => ({
  opened: null,
  trail: [],
  open: (viewId, builtin) => set((state) => {
    if (state.opened?.viewId === viewId && state.opened.builtin === builtin) return state;
    return { opened: builtin ? { viewId, builtin } : { viewId }, trail: [...state.trail, state.opened].slice(-MAX_BACK_STEPS) };
  }),
  back: () => set((state) => (state.trail.length === 0 ? { opened: null } : { opened: state.trail.at(-1) ?? null, trail: state.trail.slice(0, -1) })),
  home: () => set({ opened: null, trail: [] }),
}));
