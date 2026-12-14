import { findLiveSpace, type ComputersState, type TerminalsPort } from "@mos/client";
import type { ComputerId, SpaceId, TerminalFacts } from "@mos/contracts";
import { useCallback, useMemo, useSyncExternalStore } from "react";

import { computersPort, useComputers } from "../computers/use-computers";
import { withSessionAgents } from "../terminal/facts";
import { useAllWorkspaces } from "../terminal/store";
import { useTerminals, useWorld } from "../world";

type Port = readonly [ComputerId, TerminalsPort];
type FactsMap = ReadonlyMap<string, readonly TerminalFacts[]>;

let cache: { readonly parts: readonly (readonly TerminalFacts[])[]; readonly value: FactsMap } | undefined;

const snapshotOf = (ports: readonly Port[]): FactsMap => {
  const parts = ports.map(([, port]) => port.facts());
  if (cache && cache.parts.length === parts.length && cache.parts.every((part, index) => part === parts[index]))
    return cache.value;
  const value = new Map(ports.map(([id], index) => [id, parts[index] ?? []]));
  cache = { parts, value };
  return value;
};

const noFacts: readonly TerminalFacts[] = [];

/** Where a workspace's terminals run: `computer:<id>` or a live Space from another computer. */
export const workspaceComputer = (key: string, remote: ComputersState) => {
  if (key.startsWith("computer:"))
    return { computerId: key.slice("computer:".length), spaceId: undefined as SpaceId | undefined };
  if (!key.startsWith("space:")) return undefined;
  const spaceId = key.slice("space:".length);
  const ref = findLiveSpace(remote, spaceId);
  return ref ? { computerId: ref.computer.id, spaceId: ref.id } : undefined;
};

/** Terminal facts for every computer that has open terminals, keyed by computer id. */
export const useFactsByComputer = () => {
  const world = useWorld();
  const local = useTerminals();
  const remote = useComputers();
  const workspaces = useAllWorkspaces();
  const ports = useMemo(() => {
    const busy = new Set(
      Object.entries(workspaces)
        .filter(([, workspace]) => workspace.tabs.length > 0)
        .flatMap(([key]) => workspaceComputer(key, remote)?.computerId ?? []),
    );
    return world.computers.flatMap((computer): Port[] => {
      if (computer.isThisComputer) return [[computer.id, local]];
      if (computer.reachability !== "online" || !busy.has(computer.id)) return [];
      const port = computersPort().terminals(computer.id);
      return port ? [[computer.id, port]] : [];
    });
  }, [world.computers, local, remote, workspaces]);
  const subscribe = useCallback(
    (onChange: () => void) => {
      const stops = ports.map(([, port]) => port.subscribe(onChange));
      return () => {
        for (const stop of stops) stop();
      };
    },
    [ports],
  );
  const map = useSyncExternalStore(subscribe, () => snapshotOf(ports));
  const filled = useMemo(
    () => new Map([...map].map(([id, facts]) => [id, withSessionAgents(facts, world.sessions)])),
    [map, world.sessions],
  );
  return useCallback((computerId: string) => filled.get(computerId) ?? noFacts, [filled]);
};
