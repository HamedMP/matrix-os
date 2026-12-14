import { ComputerId, type AgentInstallation, type ComputerId as ComputerKey } from "@mos/contracts";

import { listPortAgents } from "../agent-list.ts";
import { hostFiles } from "../files/index.ts";
import type { FilesPort } from "../files/port.ts";
import type { MatrixClient, WorldSnapshot } from "../index.ts";
import { hostTerminals } from "../local/index.ts";
import type { TerminalsPort } from "../local/port.ts";
import { applyCommand } from "./commands.ts";
import { browserStorage, loadWorld, saveWorld, type WorldStorage } from "./storage.ts";

export type { WorldStorage } from "./storage.ts";

const cmp = (slug: string) => ComputerId.parse(`cmp_${slug}`);

export const freshInstallWorld: WorldSnapshot = {
  computers: [
    { id: cmp("this"), name: "This computer", connection: "local", reachability: "online", isThisComputer: true },
  ],
  sessions: [],
  projects: [],
  spaces: [],
  accounts: [],
  openTabs: [],
  lastDeleted: null,
};

type SimulatedOptions = {
  readonly seed?: WorldSnapshot;
  readonly storage?: WorldStorage | null;
  readonly files?: FilesPort;
  readonly terminals?: TerminalsPort;
  readonly agentInstallations?: Readonly<Partial<Record<ComputerKey, readonly AgentInstallation[]>>>;
};

export const createSimulatedClient = ({
  seed = freshInstallWorld,
  storage,
  files = hostFiles(),
  terminals = hostTerminals(),
  agentInstallations,
}: SimulatedOptions = {}): MatrixClient => {
  const store = storage === null ? undefined : (storage ?? browserStorage());
  const listeners = new Set<() => void>();
  let world = loadWorld(store, seed);
  return {
    files,
    terminals,
    listAgents: async (computerId) => agentInstallations?.[computerId] ?? listPortAgents(terminals, computerId),
    snapshot: () => world,
    subscribe: (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    dispatch: (command) => {
      const outcome = applyCommand(world, command);
      if (outcome.world !== world) {
        world = outcome.world;
        saveWorld(store, world);
        for (const listener of listeners) listener();
      }
      return outcome.result;
    },
  };
};
