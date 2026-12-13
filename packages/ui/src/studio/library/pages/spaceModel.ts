export interface WorkingFolder {
  computerId: string;
  path?: string;
}

export interface SpaceMembership {
  id: string;
  title: string;
  tabs: readonly string[];
  projects: readonly string[];
  computerId?: string;
  intakeProjectId?: string;
  start?: WorkingFolder & { projectId: string };
}

export const linked = (space: Pick<SpaceMembership, "projects">) => space.projects;

export function linkProject<T extends Pick<SpaceMembership, "projects" | "start">>(space: T, id: string, present: boolean): T {
  const links = linked(space);
  return {
    ...space,
    projects: present ? links.includes(id) ? links : [...links, id] : links.filter((project) => project !== id),
    ...(!present && space.start?.projectId === id ? { start: undefined } : {}),
  };
}

export function linkTab<T extends Pick<SpaceMembership, "tabs">>(space: T, id: string, present: boolean): T {
  return {
    ...space,
    tabs: present ? space.tabs.includes(id) ? space.tabs : [...space.tabs, id] : space.tabs.filter((tab) => tab !== id),
  };
}

export function defaults(space: Pick<SpaceMembership, "start" | "computerId"> | undefined, fallback: WorkingFolder): WorkingFolder {
  if (space?.start) return { computerId: space.start.computerId, path: space.start.path };
  if (space) return { computerId: space.computerId ?? fallback.computerId };
  return fallback;
}

type Filing = { kind: "ignore" } | { kind: "file"; spaceId: string } | { kind: "create"; computerId: string };

export function fileSession(
  spaces: readonly SpaceMembership[],
  session: { kind: "chat" | "agent" | "terminal"; computerId: string; projectId?: string },
  explicitSpace?: string,
  computersWithSavedTabs: readonly string[] = [],
): Filing {
  if (explicitSpace) return spaces.some(({ id }) => id === explicitSpace) ? { kind: "file", spaceId: explicitSpace } : { kind: "ignore" };
  const existing = (session.projectId && spaces.find(({ intakeProjectId }) => intakeProjectId === session.projectId))
    || spaces.find(({ computerId }) => computerId === session.computerId);
  if (existing) return { kind: "file", spaceId: existing.id };
  return session.kind !== "agent" && !computersWithSavedTabs.includes(session.computerId)
    ? { kind: "create", computerId: session.computerId }
    : { kind: "ignore" };
}

type Place = { kind: "all" | "computer" | "project" | "space"; id: string; label: string };
export const tabScope = (place: Place) => place.label;
export function scopeText(kind: Place["kind"], title: string) {
  if (kind === "all") return "All computers";
  return (kind === "computer" ? "On " : "In ") + title;
}
export function placeState(place: Place, selected: Place, page: string, all = false) {
  if (place.kind !== selected.kind || place.id !== selected.id) return "";
  if (page === "Sessions") return all ? "tabs" : "filter";
  return ["Directory", "File", "New project"].includes(page) ? "tabs" : "on";
}
