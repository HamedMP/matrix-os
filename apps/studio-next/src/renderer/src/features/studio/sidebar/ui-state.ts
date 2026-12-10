import { z } from "zod/v4";
import { create } from "zustand";
import { readPersisted, writePersisted } from "@/platform/persist";
import type { Scope, StatusChip } from "./model";

/**
 * The sidebar's own UI state: which space or project the list shows (remembered), the search and
 * its chips, the row being renamed in place, the space being created, Idle 3d+ select mode.
 */
const SELECTION_KEY = "sidebar.selection.v1";
const ScopeSchema = z.object({ kind: z.enum(["space", "project", "computer", "folder"]), id: z.string().min(1).max(300) }).strict();

function loadSelection(): Scope | null {
  const parsed = ScopeSchema.safeParse(readPersisted(SELECTION_KEY));
  return parsed.success ? parsed.data : null;
}

interface SidebarUiState {
  selection: Scope | null;
  query: string;
  chips: StatusChip[];
  renaming: string | null;
  creatingSpace: string | null;
  idleSelect: string[] | null;
  select(scope: Scope): void;
  setQuery(query: string): void;
  toggleChip(chip: StatusChip): void;
  clearSearch(): void;
  setRenaming(key: string | null): void;
  setCreatingSpace(computer: string | null): void;
  setIdleSelect(keys: string[] | null): void;
}

export const useSidebarUi = create<SidebarUiState>((set, get) => ({
  selection: loadSelection(),
  query: "",
  chips: [],
  renaming: null,
  creatingSpace: null,
  idleSelect: null,
  select(scope) {
    set({ selection: scope });
    writePersisted(SELECTION_KEY, scope);
  },
  setQuery: (query) => set({ query: query.slice(0, 128) }),
  toggleChip(chip) {
    const chips = get().chips.includes(chip) ? get().chips.filter((entry) => entry !== chip) : [...get().chips, chip];
    set({ chips });
  },
  clearSearch: () => set({ query: "", chips: [] }),
  setRenaming: (renaming) => set({ renaming }),
  setCreatingSpace: (creatingSpace) => set({ creatingSpace }),
  setIdleSelect: (idleSelect) => set({ idleSelect }),
}));
