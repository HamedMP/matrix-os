import type { SidebarOwnerSpaces } from "./sidebar-model.js";
import { sameSpaceComputer, type StudioSidebarV1Scope } from "./sidebar-v1.js";

export interface LibraryLaunch {
  computerId: string;
  folder?: string;
}

// Resolve durable device/slot identities through the current host, never a display name.
// null means that a specific destination is unavailable. Do not fall back to another host.
export function libraryLaunch(
  scope: StudioSidebarV1Scope,
  owner: SidebarOwnerSpaces,
  lastComputerId: string,
): LibraryLaunch | null {
  if (scope.kind === "computer") return { computerId: scope.id };
  if (scope.kind === "project") return scope.computerId ? { computerId: scope.computerId } : null;
  if (scope.kind === "all") return { computerId: lastComputerId };
  const space = owner.spaces.find((item) => "user:" + item.id === scope.id);
  if (!space && scope.id.startsWith("user:")) return null;
  const folder = space?.linkedProject?.folder;
  const identity =
    folder?.computer ??
    (space?.placement.kind === "computer"
      ? space.placement.computer
      : scope.kind === "space"
        ? scope.boundComputer
        : undefined);
  if (!identity) return { computerId: scope.computerId ?? lastComputerId };
  const computerId = Object.keys(owner.computers).find((id) => sameSpaceComputer(owner.computers[id], identity));
  if (!computerId) return null;
  return folder ? { computerId, folder: folder.path } : { computerId };
}
