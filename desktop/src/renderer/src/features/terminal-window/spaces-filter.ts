// The Spaces filter (ENG-521): with many Preview Computers the list drowns out
// this device, the Main Computer and the Additional computers. Spaces can be
// narrowed by name and by kind, and Preview Computers wait under one fold.
// Pure, so the sidebar and its tests share one derivation.

/** What kind of machine a space is, for the filter's toggles. */
export type SpaceGroup = "this" | "main" | "additional" | "preview";
export const SPACE_GROUPS: readonly SpaceGroup[] = ["this", "main", "additional", "preview"];
export const SPACE_GROUP_LABEL: Record<SpaceGroup, string> = {
  this: "This device", main: "Main", additional: "Additional", preview: "Previews",
};
/** A typed filter is bounded like a space name. */
export const SPACES_QUERY_MAX = 64;

export interface FilterableMachine {
  id: string;
  name: string;
  group: SpaceGroup;
}

export interface SpacesFilterResult<T extends FilterableMachine> {
  /** Machines listed in the main list. */
  shown: T[];
  /** Preview Computers, listed under their own fold. */
  previews: T[];
  /** For a machine shown only because some of its projects match: just those projects. */
  projectsOf(machineId: string): ((space: string) => boolean) | null;
}

const normalize = (text: string) => text.trim().toLowerCase().slice(0, SPACES_QUERY_MAX);

/**
 * The machines to list for a typed filter and the kinds switched off. A
 * machine matches by the name it shows (a rename included), or by any of its
 * projects' shown names; then only the matching projects are listed under it.
 */
export function filterSpaces<T extends FilterableMachine>(
  machines: readonly T[],
  query: string,
  hidden: readonly SpaceGroup[],
  projects: (machineId: string) => readonly string[],
  shownName: (machineId: string, space?: string) => string | undefined = () => undefined,
): SpacesFilterResult<T> {
  const text = normalize(query);
  const off = new Set(hidden);
  const narrowed = new Map<string, (space: string) => boolean>();
  const kept = machines.filter((machine) => {
    if (off.has(machine.group)) return false;
    if (!text || (shownName(machine.id) ?? machine.name).toLowerCase().includes(text)) return true;
    const match = (space: string) => (shownName(machine.id, space) ?? space).toLowerCase().includes(text);
    if (!projects(machine.id).some(match)) return false;
    narrowed.set(machine.id, match);
    return true;
  });
  return {
    shown: kept.filter((machine) => machine.group !== "preview"),
    previews: kept.filter((machine) => machine.group === "preview"),
    projectsOf: (machineId) => narrowed.get(machineId) ?? null,
  };
}

/** The machines in the order Spaces shows them, for Ctrl+1…9: listed ones, then previews when their fold is open. */
export function shownMachineOrder<T extends FilterableMachine>(result: SpacesFilterResult<T>, previewsOpen: boolean): string[] {
  return [...result.shown, ...(previewsOpen ? result.previews : [])].map((machine) => machine.id);
}

/** A Previews fold choice made while a filter is typed: it holds for that filter only, never for the saved fold. */
export interface PreviewsFoldChoice {
  query: string;
  open: boolean;
}

/** The typed filter as the fold choice keys it. */
export function spacesQueryKey(query: string): string {
  return normalize(query);
}

/**
 * Whether the Previews fold is open. A filter matching a preview opens it so the match is in view, until
 * the person closes it for that filter; with no such filter the saved fold stands.
 */
export function previewsFoldOpen(saved: boolean, query: string, matchingPreviews: number, choice: PreviewsFoldChoice | null): boolean {
  const key = normalize(query);
  if (key === "" || matchingPreviews === 0) return saved;
  return choice?.query === key ? choice.open : true;
}

/** Whether the filter narrows anything now, so its controls stay on screen to undo it. */
export function filterActive(query: string, hidden: readonly SpaceGroup[]): boolean {
  return normalize(query) !== "" || hidden.length > 0;
}

/** A Matrix computer's kind for the filter: a Preview Computer, the Main Computer, or an additional one. */
export function computerSpaceGroup(computer: { kind: string; label: string }): SpaceGroup {
  return computer.kind === "preview" ? "preview" : computer.label === "Main Computer" ? "main" : "additional";
}

/** The line Spaces shows when a typed filter matches nothing. */
export function spacesEmptyMessage(query: string): string {
  return `No spaces match “${query.trim().slice(0, SPACES_QUERY_MAX)}”`;
}
