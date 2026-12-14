import { computersIn, projectsIn, projectsOn, spacesWith, type WorldSnapshot } from "@mos/client";
import type { LiveItem } from "./live";
import type { Scope } from "./scope";

const unique = <T extends { readonly id: string }>(list: readonly T[]) =>
  list.filter((entry, index) => list.findIndex((other) => other.id === entry.id) === index);

/** What a place contains: its sessions, and the computers, projects and Spaces they touch. */
export const placeContents = (world: WorldSnapshot, scope: Scope, items: readonly LiveItem[]) => {
  const withItems = <T extends { readonly id: string }>(all: readonly T[], ids: readonly (string | null)[]) =>
    all.filter((entry) => ids.includes(entry.id));
  const itemComputers = withItems(
    world.computers,
    items.map((item) => item.computerId),
  );
  const itemProjects = withItems(
    world.projects,
    items.map((item) => item.projectId),
  );
  const itemSpaces = world.spaces.filter((space) => items.some((item) => item.spaceIds.includes(space.id)));
  switch (scope.kind) {
    case "all":
      return { computers: world.computers, projects: world.projects, spaces: world.spaces };
    case "computer":
      return {
        computers: world.computers.filter((computer) => computer.id === scope.computerId),
        projects: projectsOn(world, scope.computerId),
        spaces: world.spaces.filter(
          (space) =>
            space.startIn?.computerId === scope.computerId ||
            computersIn(world, space).some((computer) => computer.id === scope.computerId),
        ),
      };
    case "project": {
      const project = world.projects.find((candidate) => candidate.id === scope.projectId);
      const located = world.computers.filter((computer) =>
        project?.locations.some((location) => location.computerId === computer.id),
      );
      return {
        computers: unique([...located, ...itemComputers]),
        projects: project ? [project] : [],
        spaces: unique([...(project ? spacesWith(world, project) : []), ...itemSpaces]),
      };
    }
    case "space": {
      const space = world.spaces.find((candidate) => candidate.id === scope.spaceId);
      return {
        computers: unique([
          ...world.computers.filter((computer) => computer.id === space?.startIn?.computerId),
          ...itemComputers,
        ]),
        projects: unique([...(space ? projectsIn(world, space) : []), ...itemProjects]),
        spaces: space ? [space] : [],
      };
    }
  }
};
