import { liveSpaces, type ComputersState } from "@mos/client";
import type { LiveWorld, RemoteComputer } from "@mos/contracts";

type Machine = {
  readonly name: string;
  readonly id: string;
  readonly state: "connected" | "connecting" | "needs_login" | "unreachable";
};

type World = LiveWorld & {
  readonly machineId?: string;
  readonly machines?: readonly Machine[];
  readonly hiddenFinished?: number;
};

export const hiddenFinished = (world: World) => world.hiddenFinished ?? 0;

export const peerComputers = (state: ComputersState, source: World) => {
  const spaces = liveSpaces(state);
  const owners = new Map<string, RemoteComputer | null>();
  for (const computer of state.computers) {
    const world: World | undefined = state.live[computer.id]?.world;
    if (!world?.machineId || world.state !== "ready") continue;
    owners.set(world.machineId, owners.has(world.machineId) ? null : computer);
  }
  const peers = new Map<string, Machine | null>();
  for (const machine of source.machines ?? []) peers.set(machine.name, machine);
  for (const terminal of source.terminals) {
    const alias = /^([a-z0-9._-]+)\/t[a-z0-9]+$/iu.exec(terminal.address)?.[1];
    if (alias && !peers.has(alias)) peers.set(alias, null);
  }
  return [...peers].map(([alias, machine]) => {
    const computer = machine && machine.id !== source.machineId ? owners.get(machine.id) : null;
    return {
      alias,
      computer,
      state: machine?.state,
      spaces: computer ? spaces.filter((ref) => ref.computer.id === computer.id) : [],
    };
  });
};

export const peerTerminals = (state: ComputersState, source: World) => {
  const targets = new Map<string, string>();
  for (const peer of peerComputers(state, source)) {
    if (!peer.computer || peer.state !== "connected" || state.tunnels[peer.computer.id]?.state !== "online") continue;
    for (const terminal of state.live[peer.computer.id]?.world.terminals ?? []) {
      if (terminal.sessionId && !terminal.address.includes("/"))
        targets.set(`${peer.alias}/${terminal.address}`, terminal.sessionId);
    }
  }
  return targets;
};
