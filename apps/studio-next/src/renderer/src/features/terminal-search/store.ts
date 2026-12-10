import { create } from "zustand";

/** Search all terminal output (3c.5): open from ⌘K, the palette's "Search all terminal output". */
export const useOutputSearch = create<{ open: boolean; setOpen(open: boolean): void }>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));
