import { create } from "zustand";

/**
 * Which sidebar groups (computer, project, kind) are open, remembered across launches.
 * Only groups the person toggled are stored; the rest use their default. Bounded: the
 * oldest entries drop past MAX_ENTRIES so the map can't grow with every project ever seen.
 */
export const COLLAPSE_STORAGE_KEY = "studio.sidebar.groups.v1";
export const MAX_ENTRIES = 400;

type Groups = Record<string, boolean>;

function load(storage: Pick<Storage, "getItem"> | undefined): Groups {
  try {
    const raw = storage?.getItem(COLLAPSE_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const groups: Groups = {};
    for (const [key, value] of Object.entries(parsed).slice(-MAX_ENTRIES)) if (typeof value === "boolean" && key.length <= 300) groups[key] = value;
    return groups;
  } catch (error: unknown) {
    console.warn("[studio] sidebar groups unreadable, starting fresh", error instanceof Error ? error.name : "unknown");
    return {};
  }
}

function save(storage: Pick<Storage, "setItem"> | undefined, groups: Groups): void {
  try {
    storage?.setItem(COLLAPSE_STORAGE_KEY, JSON.stringify(groups));
  } catch (error: unknown) {
    console.warn("[studio] sidebar groups not saved", error instanceof Error ? error.name : "unknown");
  }
}

/** Sets one group, moving it to the newest end and dropping the oldest past the cap. */
export function withGroup(groups: Groups, id: string, open: boolean): Groups {
  const { [id]: _previous, ...rest } = groups;
  const entries = Object.entries({ ...rest, [id]: open });
  return Object.fromEntries(entries.slice(-MAX_ENTRIES));
}

const storage = typeof window === "undefined" ? undefined : window.localStorage;

interface GroupsState {
  groups: Groups;
  toggle(id: string, defaultOpen: boolean): void;
}

export const useSidebarGroups = create<GroupsState>((set, get) => ({
  groups: load(storage),
  toggle(id, defaultOpen) {
    const groups = withGroup(get().groups, id, !(get().groups[id] ?? defaultOpen));
    set({ groups });
    save(storage, groups);
  },
}));

/** Open state of one group and its toggle. */
export function useGroupOpen(id: string, defaultOpen = true): [boolean, () => void] {
  const open = useSidebarGroups((state) => state.groups[id] ?? defaultOpen);
  return [open, () => useSidebarGroups.getState().toggle(id, defaultOpen)];
}
