import { findLiveSpace, type ComputersState, type TerminalsPort } from "@mos/client";
import type { ComputerId, SpaceId, TerminalFacts } from "@mos/contracts";
import { useCallback, useMemo, useSyncExternalStore } from "react";

import { computersPort, useComputers } from "../computers/use-computers";
import { withSessionAgents } from "../terminal/facts";
import { useAllWorkspaces } from "../terminal/store";
import { useTerminals, useWorld } from "../world";

type Port = readonly [ComputerId, TerminalsPort];
type Observed = readonly [ComputerId, readonly TerminalFacts[]];
type FactsMap = ReadonlyMap<string, readonly TerminalFacts[]>;

const factsSnapshot = (ports: readonly Port[]) => {
  let parts: readonly Observed[] = [];
  let value: FactsMap = new Map();
  return () => {
    const next = ports.map(([id, port]): Observed => [id, port.facts()]);
    if (
      parts.length !== next.length ||
      next.some(([id, facts], index) => {
        const previous = parts[index];
        return !previous || previous[0] !== id || previous[1] !== facts;
      })
    ) {
      parts = next;
      value = new Map(next);
    }
    return value;
  };
};

const noFacts: readonly TerminalFacts[] = [];

/** Where a workspace's terminals run: `computer:<id>` or a live Space from another computer. */
export const workspaceComputer = (
  key: string,
  remote: ComputersState,
): { computerId: string; spaceId: SpaceId | undefined } | undefined => {
  if (key.startsWith("computer:")) return { computerId: key.slice("computer:".length), spaceId: undefined };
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
  const snapshot = useMemo(() => factsSnapshot(ports), [ports]);
  const map = useSyncExternalStore(subscribe, snapshot);
  const filled = useMemo(
    () =>
      new Map(
        [...map].map(([id, facts]) => [
          id,
          withSessionAgents(
            facts,
            world.sessions.filter((session) => session.computerId === id),
          ),
        ]),
      ),
    [map, world.sessions],
  );
  return useCallback((computerId: string) => filled.get(computerId) ?? noFacts, [filled]);
};
