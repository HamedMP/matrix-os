import type {
  ComputerId,
  JoinProgress,
  LiveWorld,
  RemoteComputer,
  SshHostList,
  SshTarget,
  TunnelStatus,
  UpdateRemoteComputer,
} from "@mos/contracts";

import type { TerminalsPort } from "../local/port.ts";

export type LiveSnapshot = { readonly world: LiveWorld; readonly receivedAt: string };

export type ComputersState = {
  readonly loaded: boolean;
  readonly computers: readonly RemoteComputer[];
  readonly tunnels: Readonly<Record<string, TunnelStatus>>;
  readonly live: Readonly<Record<string, LiveSnapshot>>;
  readonly joins: Readonly<Record<string, JoinProgress>>;
};

export type ComputersPort = {
  readonly availability: "desktop" | "needs-desktop";
  readonly snapshot: () => ComputersState;
  readonly subscribe: (onChange: () => void) => () => void;
  readonly hosts: () => Promise<SshHostList>;
  readonly join: (host: SshTarget) => string;
  readonly forgetJoin: (joinId: string) => void;
  readonly update: (change: UpdateRemoteComputer) => Promise<void>;
  readonly remove: (computerId: ComputerId) => Promise<void>;
  readonly retry: (computerId: ComputerId) => void;
  readonly terminals: (computerId: ComputerId) => TerminalsPort | null;
};

export const emptyComputers: ComputersState = { loaded: true, computers: [], tunnels: {}, live: {}, joins: {} };
