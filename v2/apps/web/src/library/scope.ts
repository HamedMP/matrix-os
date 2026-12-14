import type { WorldSnapshot } from "@mos/client";
import { ComputerId, ProjectId, SpaceId } from "@mos/contracts";
import { useSyncExternalStore } from "react";
import { z } from "zod";

/** The place the sidebar is filtered to: every computer, one computer, one project or one Space. */
const Scope = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("all") }),
  z.object({ kind: z.literal("computer"), computerId: ComputerId }),
  z.object({ kind: z.literal("project"), projectId: ProjectId }),
  z.object({ kind: z.literal("space"), spaceId: SpaceId }),
]);
export type Scope = z.infer<typeof Scope>;

const storageKey = "mos.scope";
export const allComputers: Scope = { kind: "all" };
const listeners = new Set<() => void>();

const read = (): Scope => {
  try {
    const parsed = Scope.safeParse(JSON.parse(window.localStorage.getItem(storageKey) ?? "null"));
    return parsed.success ? parsed.data : allComputers;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return allComputers;
  }
};

export const scopeKey = (scope: Scope) => {
  switch (scope.kind) {
    case "all":
      return "all";
    case "computer":
      return `computer:${scope.computerId}`;
    case "project":
      return `project:${scope.projectId}`;
    case "space":
      return `space:${scope.spaceId}`;
  }
};

let scope = read();

export const currentScope = () => scope;

export const setScope = (next: Scope) => {
  if (scopeKey(next) === scopeKey(scope)) return;
  scope = next;
  window.localStorage.setItem(storageKey, JSON.stringify(next));
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const useScope = () => useSyncExternalStore(subscribe, currentScope);

/** The scope, falling back to All computers when its place is gone. */
export const resolveScope = (world: WorldSnapshot, wanted: Scope): Scope => {
  const exists =
    wanted.kind === "all" ||
    (wanted.kind === "computer" && world.computers.some((computer) => computer.id === wanted.computerId)) ||
    (wanted.kind === "project" && world.projects.some((project) => project.id === wanted.projectId)) ||
    (wanted.kind === "space" && world.spaces.some((space) => space.id === wanted.spaceId));
  return exists ? wanted : allComputers;
};

/** Where a new terminal or chat starts for the current scope. */
export const startTarget = (world: WorldSnapshot, wanted: Scope) => {
  const online = (id: string) =>
    world.computers.some(
      (computer) => computer.id === id && (computer.isThisComputer || computer.reachability === "online"),
    );
  const here = world.computers.find((computer) => computer.isThisComputer);
  const fallback = here ? { computerId: here.id, cwd: null } : undefined;
  const resolved = resolveScope(world, wanted);
  switch (resolved.kind) {
    case "all":
      return fallback;
    case "computer":
      return online(resolved.computerId) ? { computerId: resolved.computerId, cwd: null } : fallback;
    case "project": {
      const locations = world.projects.find((project) => project.id === resolved.projectId)?.locations ?? [];
      const best =
        locations.find((location) => location.computerId === here?.id) ??
        locations.find((location) => online(location.computerId));
      return best ? { computerId: best.computerId, cwd: best.path } : fallback;
    }
    case "space": {
      const start = world.spaces.find((space) => space.id === resolved.spaceId)?.startIn;
      if (!start || !online(start.computerId)) return fallback;
      return { computerId: start.computerId, cwd: start.path === "~" ? null : start.path };
    }
  }
};
