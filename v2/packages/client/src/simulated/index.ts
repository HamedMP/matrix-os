import { ComputerId } from "@mos/contracts";

import type { MatrixClient, WorldSnapshot } from "../index.ts";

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
};

export const createSimulatedClient = (world: WorldSnapshot = freshInstallWorld): MatrixClient => {
  const listeners = new Set<() => void>();
  return {
    snapshot: () => world,
    subscribe: (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
  };
};
