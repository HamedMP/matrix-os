import { create } from "zustand";

/** Which computer the Studio sidebar shows: null = All computers (the Herdr model). */
export const useComputerFilter = create<{ slot: string | null; set(slot: string | null): void }>((set) => ({
  slot: null,
  set: (slot) => set({ slot }),
}));
