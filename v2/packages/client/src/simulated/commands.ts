import {
  LibraryCommand,
  sameLibraryName,
  type CommandError,
  type CommandResult,
  type Computer,
  type ComputerId,
  type DesktopPreferencesCommand,
  type LibraryCommandInput,
  type Project,
  type ProjectId,
  type Space,
  type SpaceId,
} from "@mos/contracts";

import type { MatrixClient, WorldSnapshot } from "../index.ts";

export const projectLimit = 500;
export const spaceLimit = 200;

type Outcome = { readonly world: WorldSnapshot; readonly result: CommandResult };

const fail = (world: WorldSnapshot, error: CommandError): Outcome => ({ world, result: { ok: false, error } });
const done = (world: WorldSnapshot): Outcome => ({ world, result: { ok: true } });

export type LibraryClient = Omit<MatrixClient, "dispatch"> & {
  readonly dispatch: (
    command: LibraryCommandInput | DesktopPreferencesCommand,
    discovered?: readonly ComputerId[],
  ) => CommandResult;
};

const knowsProjects = (world: WorldSnapshot, ids: readonly ProjectId[]) =>
  ids.every((id) => world.projects.some((project) => project.id === id));

const projectNameTaken = (world: WorldSnapshot, name: string, except?: ProjectId) =>
  world.projects.some((project) => project.id !== except && sameLibraryName(project.name, name));

const insertAt = <T>(items: readonly T[], index: number, item: T) => [
  ...items.slice(0, index),
  item,
  ...items.slice(index),
];

const replaceProject = (world: WorldSnapshot, next: Project) => ({
  ...world,
  projects: world.projects.map((project) => (project.id === next.id ? next : project)),
});

const replaceSpace = (world: WorldSnapshot, next: Space) => ({
  ...world,
  spaces: world.spaces.map((space) => (space.id === next.id ? next : space)),
});

const setLink = (world: WorldSnapshot, spaceId: SpaceId, projectId: ProjectId, linked: boolean): Outcome => {
  const space = world.spaces.find((candidate) => candidate.id === spaceId);
  if (!space) return fail(world, "not-found");
  if (!knowsProjects(world, [projectId])) return fail(world, "unknown-project");
  if (space.projectIds.includes(projectId) === linked) return done(world);
  const projectIds = linked ? [...space.projectIds, projectId] : space.projectIds.filter((id) => id !== projectId);
  return done(replaceSpace(world, { ...space, projectIds }));
};

const undoDelete = (world: WorldSnapshot): Outcome => {
  const deleted = world.lastDeleted;
  if (!deleted) return fail(world, "nothing-to-undo");
  if (deleted.kind === "project") {
    if (
      world.projects.some((project) => project.id === deleted.project.id) ||
      projectNameTaken(world, deleted.project.name)
    )
      return fail(world, "exists");
    const spaces = world.spaces.map((space) =>
      deleted.spaceIds.includes(space.id) && !space.projectIds.includes(deleted.project.id)
        ? { ...space, projectIds: [...space.projectIds, deleted.project.id] }
        : space,
    );
    const projects = insertAt(world.projects, Math.min(deleted.index, world.projects.length), deleted.project);
    return done({ ...world, projects, spaces, lastDeleted: null });
  }
  if (world.spaces.some((space) => space.id === deleted.space.id)) return fail(world, "exists");
  const space = { ...deleted.space, projectIds: deleted.space.projectIds.filter((id) => knowsProjects(world, [id])) };
  const spaces = insertAt(world.spaces, Math.min(deleted.index, world.spaces.length), space);
  return done({ ...world, spaces, lastDeleted: null });
};

const apply = (world: WorldSnapshot, command: LibraryCommand, discovered: readonly ComputerId[]): Outcome => {
  const knowsComputers = (ids: readonly ComputerId[]) =>
    ids.every((id) => discovered.includes(id) || world.computers.some((computer) => computer.id === id));
  switch (command.type) {
    case "createProject": {
      if (world.projects.some((project) => project.id === command.id)) return fail(world, "exists");
      if (world.projects.length >= projectLimit) return fail(world, "limit");
      if (projectNameTaken(world, command.name)) return fail(world, "exists");
      if (!knowsComputers(command.locations.map((at) => at.computerId))) return fail(world, "unknown-computer");
      const { type: _type, ...project } = command;
      return done({ ...world, projects: [...world.projects, project] });
    }
    case "updateProject": {
      const project = world.projects.find((candidate) => candidate.id === command.id);
      if (!project) return fail(world, "not-found");
      if (command.name !== undefined && projectNameTaken(world, command.name, project.id)) return fail(world, "exists");
      if (command.locations && !knowsComputers(command.locations.map((at) => at.computerId))) {
        return fail(world, "unknown-computer");
      }
      return done(
        replaceProject(world, {
          ...project,
          name: command.name ?? project.name,
          icon: command.icon ?? project.icon,
          color: command.color ?? project.color,
          locations: command.locations ?? project.locations,
        }),
      );
    }
    case "deleteProject": {
      const index = world.projects.findIndex((project) => project.id === command.id);
      const project = world.projects[index];
      if (!project) return fail(world, "not-found");
      const spaceIds = world.spaces.filter((space) => space.projectIds.includes(project.id)).map((space) => space.id);
      return done({
        ...world,
        projects: world.projects.filter((candidate) => candidate.id !== project.id),
        spaces: world.spaces.map((space) =>
          spaceIds.includes(space.id)
            ? { ...space, projectIds: space.projectIds.filter((id) => id !== project.id) }
            : space,
        ),
        lastDeleted: { kind: "project", project, index, spaceIds },
      });
    }
    case "createSpace": {
      if (world.spaces.some((space) => space.id === command.id)) return fail(world, "exists");
      if (world.spaces.length >= spaceLimit) return fail(world, "limit");
      if (!knowsProjects(world, command.projectIds)) return fail(world, "unknown-project");
      if (command.startIn && !knowsComputers([command.startIn.computerId])) return fail(world, "unknown-computer");
      const { type: _type, ...fields } = command;
      const space: Space = { ...fields, projectIds: [...new Set(fields.projectIds)], sessionIds: [] };
      return done({ ...world, spaces: [...world.spaces, space] });
    }
    case "updateSpace": {
      const space = world.spaces.find((candidate) => candidate.id === command.id);
      if (!space) return fail(world, "not-found");
      if (command.startIn && !knowsComputers([command.startIn.computerId])) return fail(world, "unknown-computer");
      return done(
        replaceSpace(world, {
          ...space,
          name: command.name ?? space.name,
          icon: command.icon ?? space.icon,
          color: command.color ?? space.color,
          startIn: command.startIn === undefined ? space.startIn : command.startIn,
        }),
      );
    }
    case "unlinkSession": {
      const space = world.spaces.find((candidate) => candidate.id === command.spaceId);
      if (!space || !space.sessionIds.includes(command.sessionId)) return fail(world, "not-found");
      const sessionIds = space.sessionIds.filter((id) => id !== command.sessionId);
      return done(replaceSpace(world, { ...space, sessionIds }));
    }
    case "deleteSpace": {
      const index = world.spaces.findIndex((space) => space.id === command.id);
      const space = world.spaces[index];
      if (!space) return fail(world, "not-found");
      return done({
        ...world,
        spaces: world.spaces.filter((candidate) => candidate.id !== space.id),
        lastDeleted: { kind: "space", space, index },
      });
    }
    case "linkProject":
      return setLink(world, command.spaceId, command.projectId, true);
    case "unlinkProject":
      return setLink(world, command.spaceId, command.projectId, false);
    case "undoDelete":
      return undoDelete(world);
    case "updateComputer": {
      const computer = world.computers.find((candidate) => candidate.id === command.id);
      if (!computer) return fail(world, "not-found");
      const next: Computer = {
        ...computer,
        name: command.name ?? computer.name,
        icon: command.icon ?? computer.icon,
        color: command.color ?? computer.color,
      };
      return done({ ...world, computers: world.computers.map((entry) => (entry.id === next.id ? next : entry)) });
    }
  }
};

export const applyCommand = (
  world: WorldSnapshot,
  input: LibraryCommandInput,
  discovered: readonly ComputerId[] = [],
): Outcome => {
  const parsed = LibraryCommand.safeParse(input);
  return parsed.success ? apply(world, parsed.data, discovered) : fail(world, "invalid");
};
