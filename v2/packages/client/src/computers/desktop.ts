import {
  ComputersMessage,
  JoinProgress,
  RemoteComputerList,
  SshHostList,
  terminalPortMessage,
  type ComputerId,
  type ComputersRequest,
  type LiveWorld,
} from "@mos/contracts";

import { desktopTerminals } from "../local/desktop.ts";
import type { TerminalsPort } from "../local/port.ts";
import type { DesktopComputersBridge } from "./bridge.ts";
import type { ComputersPort, ComputersState } from "./port.ts";

const pollMs = 1500;
const staleMs = 15_000;
const maxJoins = 16;

export const desktopComputers = (bridge: DesktopComputersBridge): ComputersPort => {
  let state: ComputersState = { loaded: false, computers: [], tunnels: {}, live: {}, joins: {} };
  const listeners = new Set<() => void>();
  const terminals = new Map<string, TerminalsPort>();
  const inFlight = new Map<number, { readonly computerId: ComputerId; readonly at: number }>();
  let port: MessagePort | null = null;
  let nextId = 1;
  const portId = `computers-${crypto.randomUUID()}`;

  const publish = (change: Partial<ComputersState>) => {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  };

  const refresh = async () => {
    const parsed = RemoteComputerList.safeParse(await bridge.list());
    if (!parsed.success) return publish({ loaded: true });
    const ids = new Set<string>(parsed.data.map((computer) => computer.id));
    const live = Object.fromEntries(Object.entries(state.live).filter(([id]) => ids.has(id)));
    publish({ loaded: true, computers: parsed.data, live });
  };

  const received = (world: LiveWorld, computerId: ComputerId) =>
    publish({ live: { ...state.live, [computerId]: { world, receivedAt: new Date().toISOString() } } });

  window.addEventListener("message", (event) => {
    const data: unknown = event.data;
    if (event.source !== window || typeof data !== "object" || data === null) return;
    if (Reflect.get(data, "type") !== terminalPortMessage || Reflect.get(data, "id") !== portId) return;
    const opened = event.ports[0];
    if (!opened) return;
    port = opened;
    opened.addEventListener("message", (message) => {
      const parsed = ComputersMessage.safeParse(message.data);
      if (!parsed.success) return;
      const value = parsed.data;
      if (value.kind === "tunnels") {
        return publish({ tunnels: Object.fromEntries(value.tunnels.map((tunnel) => [tunnel.computerId, tunnel])) });
      }
      const pending = inFlight.get(value.id);
      inFlight.delete(value.id);
      if (pending && value.world) received(value.world, pending.computerId);
    });
    opened.start();
  });

  const poll = () => {
    if (!port) return;
    const now = Date.now();
    for (const [id, pending] of inFlight) if (now - pending.at > staleMs) inFlight.delete(id);
    const waiting = new Set([...inFlight.values()].map((pending) => pending.computerId));
    for (const computer of state.computers) {
      if (state.tunnels[computer.id]?.state !== "online" || waiting.has(computer.id)) continue;
      const id = nextId++;
      inFlight.set(id, { computerId: computer.id, at: now });
      const request: ComputersRequest = {
        kind: "live",
        id,
        computerId: computer.id,
        since: state.live[computer.id]?.world.revision ?? null,
      };
      port.postMessage(request);
    }
  };

  bridge.onProgress((raw) => {
    const progress = JoinProgress.safeParse(raw);
    if (!progress.success) return;
    publish({ joins: { ...state.joins, [progress.data.joinId]: progress.data } });
    if (progress.data.computer) void refresh();
  });
  bridge.requestPort(portId, "computers", null);
  void refresh();
  setInterval(poll, pollMs);

  return {
    availability: "desktop",
    snapshot: () => state,
    subscribe: (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    hosts: async () => SshHostList.parse(await bridge.hosts()),
    join: (host) => {
      const joinId = crypto.randomUUID();
      const joins = Object.entries(state.joins).slice(-(maxJoins - 1));
      publish({
        joins: {
          ...Object.fromEntries(joins),
          [joinId]: { joinId, host, step: "check", state: "running", detail: null, problem: null, computer: null },
        },
      });
      bridge.join({ joinId, host }).catch((error: unknown) => {
        if (!(error instanceof Error)) throw error;
        publish({
          joins: {
            ...state.joins,
            [joinId]: {
              joinId,
              host,
              step: "check",
              state: "failed",
              detail: "Matrix is busy. Retry in a moment.",
              problem: "failed",
              computer: null,
            },
          },
        });
      });
      return joinId;
    },
    forgetJoin: (joinId) => {
      const { [joinId]: _gone, ...rest } = state.joins;
      publish({ joins: rest });
    },
    update: async (change) => {
      await bridge.update(change);
      await refresh();
    },
    remove: async (computerId) => {
      await bridge.remove({ id: computerId });
      terminals.delete(computerId);
      await refresh();
    },
    retry: (computerId) => bridge.retry(computerId),
    terminals: (computerId) => {
      if (!state.computers.some((computer) => computer.id === computerId)) return null;
      const existing = terminals.get(computerId);
      if (existing) return existing;
      const created = desktopTerminals(
        {
          requestPort: (id, role) => bridge.requestPort(id, role, computerId),
          retry: () => bridge.retry(computerId),
          quit: () => undefined,
        },
        true,
      );
      terminals.set(computerId, created);
      return created;
    },
  };
};
