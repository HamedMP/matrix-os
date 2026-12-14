import { STUDIO_COMPUTER_ICONS } from "../../icon-map.js";
import type { StudioSidebarV1ScopeRow } from "../../model/sidebar-v1.js";
import { SIDEBAR_ROW_CAP } from "../../model/session-tree.js";
import type { DraftPlaces } from "./draft.js";
import type { Directory } from "./session-model.js";

export type DraftLibraryPlaces = Readonly<Record<Directory, readonly StudioSidebarV1ScopeRow[]>>;

/** Project occurrences are separate in Library navigation. The draft keeps one project with its available checkouts. */
export function draftPlacesFromLibrary(scopes: DraftLibraryPlaces, options: {
  canChatOnComputer(id: string): boolean;
  spaceMembers?(id: string): readonly string[];
}): DraftPlaces {
  const computers = scopes.Computers.flatMap(row => {
    if (row.scope.kind !== "computer") return [];
    const { id } = row.scope;
    const offline = row.unavailable || (row.computer && row.computer.connection !== "connected");
    const unavailableReason = offline ? "Unavailable" : !options.canChatOnComputer(id) ? "Chat unavailable" : undefined;
    return [{
      id, label: row.label, unavailable: Boolean(unavailableReason), unavailableReason,
      ...(row.computer ? { icon: STUDIO_COMPUTER_ICONS[row.computer.kind] } : {}),
    }];
  });
  const projects = new Map<string, { id: string; label: string; computerIds: string[] }>();
  for (const { scope, label } of scopes.Projects) {
    if (scope.kind !== "project" || !scope.computerId) continue;
    const project = projects.get(scope.id);
    if (!project && projects.size < SIDEBAR_ROW_CAP) {
      projects.set(scope.id, { id: scope.id, label, computerIds: [scope.computerId] });
    } else if (project && !project.computerIds.includes(scope.computerId)) {
      project.computerIds.push(scope.computerId);
    }
  }
  return {
    computers,
    projects: [...projects.values()],
    spaces: scopes.Spaces.map(({ scope, label }) => ({ id: scope.id, label, chatIds: options.spaceMembers?.(scope.id) })),
  };
}
