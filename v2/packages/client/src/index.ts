import type {
  AgentInstallation,
  AiAccount,
  CommandResult,
  Computer,
  ComputerId,
  DesktopPreferences,
  DesktopPreferencesCommand,
  LibraryCommandInput,
  Project,
  Session,
  SessionId,
  Space,
  SpaceId,
} from "@mos/contracts";

import type { ChatRouter } from "./chat/port.ts";
import type { FilesPort } from "./files/port.ts";
import type { AppsPort, InstalledApp } from "./apps/index.ts";

export * from "./apps/index.ts";
export { listPortAgents } from "./agent-list.ts";
export type { FilesAvailability, FilesPort } from "./files/port.ts";
export { filesChannels, hostFiles, unavailableFiles } from "./files/index.ts";

import type { TerminalsPort } from "./local/port.ts";

export { hostTerminals, webTerminals } from "./local/index.ts";
export * from "./computers/index.ts";
export {
  TerminalsError,
  type AttachHandlers,
  type NewTerminal,
  type TerminalConnection,
  type TerminalsAvailability,
  type TerminalsPort,
} from "./local/port.ts";

export type DeletedItem =
  | {
      readonly kind: "project";
      readonly project: Project;
      readonly index: number;
      readonly spaceIds: readonly SpaceId[];
    }
  | { readonly kind: "space"; readonly space: Space; readonly index: number };

export type WorldSnapshot = {
  readonly desktop?: DesktopPreferences;
  readonly computers: readonly Computer[];
  readonly sessions: readonly Session[];
  readonly projects: readonly Project[];
  readonly spaces: readonly Space[];
  readonly accounts: readonly AiAccount[];
  readonly openTabs: readonly SessionId[];
  readonly lastDeleted: DeletedItem | null;
  readonly appInstallations?: readonly InstalledApp[];
};

export type MatrixClient = {
  readonly chats: ChatRouter;
  readonly snapshot: () => WorldSnapshot;
  readonly subscribe: (onChange: () => void) => () => void;
  readonly dispatch: (command: LibraryCommandInput | DesktopPreferencesCommand) => CommandResult;
  readonly files: FilesPort;
  readonly terminals: TerminalsPort;
  readonly apps: AppsPort;
  readonly listAgents: (computerId: ComputerId) => Promise<readonly AgentInstallation[]>;
};

export const sessionsOn = (world: WorldSnapshot, computerId: ComputerId) =>
  world.sessions.filter((session) => session.computerId === computerId);

export const projectsOn = (world: WorldSnapshot, computerId: ComputerId) =>
  world.projects.filter((project) => project.locations.some((location) => location.computerId === computerId));

export const sessionsIn = (world: WorldSnapshot, project: Project) =>
  world.sessions.filter((session) => session.projectId === project.id);

export const spacesWith = (world: WorldSnapshot, project: Project) =>
  world.spaces.filter((space) => space.projectIds.includes(project.id));

export const projectsIn = (world: WorldSnapshot, space: Space) =>
  world.projects.filter((project) => space.projectIds.includes(project.id));

export const computersIn = (world: WorldSnapshot, space: Space) => {
  const ids = new Set(projectsIn(world, space).flatMap((project) => project.locations.map((at) => at.computerId)));
  for (const session of world.sessions) if (space.sessionIds.includes(session.id)) ids.add(session.computerId);
  return world.computers.filter((computer) => ids.has(computer.id));
};
