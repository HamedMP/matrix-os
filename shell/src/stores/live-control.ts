import { create } from "zustand";

/** A request to open or close the Live Control bar from outside it (the command palette). */
interface LiveControlToggleStore {
  seq: number;
  voice: boolean;
  toggle(voice?: boolean): void;
}

export const useLiveControlToggle = create<LiveControlToggleStore>()((set) => ({
  seq: 0,
  voice: false,
  toggle: (voice = false) => set((state) => ({ seq: state.seq + 1, voice })),
}));
