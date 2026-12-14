import { AiAccount, Computer, ComputerId, Project, Session, SessionId, Space } from "@mos/contracts";

import { InstalledApp } from "../apps/index.ts";
import type { WorldSnapshot } from "../index.ts";
import { maxInstalledApps } from "./apps.ts";
import { projectLimit, spaceLimit } from "./commands.ts";

export type WorldStorage = {
  readonly read: () => string | null;
  readonly write: (value: string) => void;
};

export const storageKey = "mos.world";
export const maxStoredBytes = 2_000_000;

const fields = {
  remoteIds: ComputerId.array()
    .max(projectLimit * 16 + spaceLimit)
    .default([]),
  computers: Computer.array().min(1).max(64),
  sessions: Session.array().max(2000),
  projects: Project.array().max(projectLimit),
  spaces: Space.array().max(spaceLimit),
  accounts: AiAccount.array().max(64),
  openTabs: SessionId.array().max(100),
  appInstallations: InstalledApp.array().max(maxInstalledApps).optional(),
};

const parseStored = (value: unknown): WorldSnapshot | undefined => {
  if (typeof value !== "object" || value === null || !("version" in value) || value.version !== 1) return undefined;
  const field = (key: keyof typeof fields): unknown => (key in value ? Reflect.get(value, key) : undefined);
  const remoteIds = fields.remoteIds.safeParse(field("remoteIds"));
  const computers = fields.computers.safeParse(field("computers"));
  const sessions = fields.sessions.safeParse(field("sessions"));
  const projects = fields.projects.safeParse(field("projects"));
  const spaces = fields.spaces.safeParse(field("spaces"));
  const accounts = fields.accounts.safeParse(field("accounts"));
  const openTabs = fields.openTabs.safeParse(field("openTabs"));
  const appInstallations = fields.appInstallations.safeParse(field("appInstallations"));
  if (
    !remoteIds.success ||
    !computers.success ||
    !sessions.success ||
    !projects.success ||
    !spaces.success ||
    !accounts.success ||
    !openTabs.success
  ) {
    return undefined;
  }
  return consistent(
    {
      computers: computers.data,
      sessions: sessions.data,
      projects: projects.data,
      spaces: spaces.data,
      accounts: accounts.data,
      openTabs: openTabs.data,
      lastDeleted: null,
      ...(appInstallations.success && appInstallations.data ? { appInstallations: appInstallations.data } : {}),
    },
    remoteIds.data,
  );
};

const consistent = (world: WorldSnapshot, remoteIds: readonly ComputerId[]): WorldSnapshot => {
  const computerIds = new Set([...remoteIds, ...world.computers.map((computer) => computer.id)]);
  const projects = world.projects.filter((project) =>
    project.locations.every((location) => computerIds.has(location.computerId)),
  );
  const projectIds = new Set(projects.map((project) => project.id));
  const spaces = world.spaces.map((space) => ({
    ...space,
    projectIds: space.projectIds.filter((id) => projectIds.has(id)),
    startIn: space.startIn && computerIds.has(space.startIn.computerId) ? space.startIn : null,
  }));
  const seen = new Set<string>();
  const appInstallations = world.appInstallations?.filter((app) => {
    const key = `${app.computerId}:${app.id}`;
    if (!computerIds.has(app.computerId) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { ...world, projects, spaces, ...(appInstallations ? { appInstallations } : {}) };
};

export const loadWorld = (storage: WorldStorage | undefined, fresh: WorldSnapshot): WorldSnapshot => {
  const raw = storage?.read();
  if (!raw || raw.length > maxStoredBytes) return fresh;
  try {
    return parseStored(JSON.parse(raw)) ?? fresh;
  } catch (error) {
    if (error instanceof SyntaxError) return fresh;
    throw error;
  }
};

export const saveWorld = (storage: WorldStorage | undefined, world: WorldSnapshot) => {
  if (!storage) return;
  const { lastDeleted: _lastDeleted, desktop: _desktop, ...rest } = world;
  const referenced = new Set([
    ...world.projects.flatMap((project) => project.locations.map((location) => location.computerId)),
    ...world.spaces.flatMap((space) => (space.startIn ? [space.startIn.computerId] : [])),
  ]);
  for (const computer of world.computers) referenced.delete(computer.id);
  const raw = JSON.stringify({ version: 1, ...rest, remoteIds: [...referenced] });
  if (raw.length > maxStoredBytes) {
    console.warn("Matrix world is too large to keep in this browser");
    return;
  }
  try {
    storage.write(raw);
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
    console.warn("Matrix could not save the world in this browser", error.name);
  }
};

export const browserStorage = (): WorldStorage | undefined => {
  if (typeof localStorage === "undefined") return undefined;
  return {
    read: () => localStorage.getItem(storageKey),
    write: (value) => localStorage.setItem(storageKey, value),
  };
};
