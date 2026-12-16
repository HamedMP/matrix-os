/**
 * Selection on the board (spec 2797 → "Change with Matrix"). A node is named
 * by its stable id (`n_` slug, never reused), so a selection survives edits,
 * drafts and reloads. `menu` is the host's context menu for one node;
 * `target` is the node the composer acts on.
 */
import { create } from "zustand";

export interface NodeRef {
  viewId: string;
  nodeId: string;
}

export interface MenuAt extends NodeRef {
  x: number;
  y: number;
}

interface SelectionState {
  target: NodeRef | null;
  menu: MenuAt | null;
  openMenu(menu: MenuAt): void;
  closeMenu(): void;
  /** Makes the node the composer's target and closes the menu. */
  select(ref: NodeRef): void;
  clear(): void;
}

export const useSelection = create<SelectionState>((set) => ({
  target: null,
  menu: null,
  openMenu: (menu) => set({ menu }),
  closeMenu: () => set({ menu: null }),
  select: (ref) => set({ target: ref, menu: null }),
  clear: () => set({ target: null, menu: null }),
}));
