import type { AiAccount, Computer, ComputerId, Project, Session, SessionId, Space } from "@mos/contracts";

export type WorldSnapshot = {
  readonly computers: readonly Computer[];
  readonly sessions: readonly Session[];
  readonly projects: readonly Project[];
  readonly spaces: readonly Space[];
  readonly accounts: readonly AiAccount[];
  readonly openTabs: readonly SessionId[];
};

export type MatrixClient = {
  readonly snapshot: () => WorldSnapshot;
  readonly subscribe: (onChange: () => void) => () => void;
};

export const sessionsOn = (world: WorldSnapshot, computerId: ComputerId) =>
  world.sessions.filter((session) => session.computerId === computerId);

export const projectsOn = (world: WorldSnapshot, computerId: ComputerId) =>
  world.projects.filter((project) => project.computerId === computerId);
