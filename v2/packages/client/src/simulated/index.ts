import { ComputerId } from "@mos/contracts";

import { hostFiles } from "../files/index.ts";
import type { FilesPort } from "../files/port.ts";
import type { MatrixClient, WorldSnapshot } from "../index.ts";
import { hostTerminals } from "../local/index.ts";
import type { TerminalsPort } from "../local/port.ts";
import { applyCommand } from "./commands.ts";
import { browserDesktopStorage, createDesktopPreferences } from "./desktop.ts";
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
  readonly desktopStorage?: WorldStorage | null;
  readonly files?: FilesPort;
  readonly terminals?: TerminalsPort;
};

export const createSimulatedClient = ({
  seed = freshInstallWorld,
  storage,
  desktopStorage = storage === null ? null : undefined,
  files = hostFiles(),
  terminals = hostTerminals(),
}: SimulatedOptions = {}): MatrixClient => {
  const store = storage === null ? undefined : (storage ?? browserStorage());
  const listeners = new Set<() => void>();
  const desktop = createDesktopPreferences(
    desktopStorage === null ? undefined : (desktopStorage ?? browserDesktopStorage()),
  );
  let world = { ...loadWorld(store, seed), desktop: desktop.snapshot() };
  return {
    files,
    terminals,
    snapshot: () => world,
    subscribe: (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    dispatch: (command) => {
      if (command.type === "updateDesktopPreferences" || command.type === "undoDesktopPreferences") {
        const result = desktop.dispatch(command);
        if (result.ok) {
          world = { ...world, desktop: desktop.snapshot() };
          for (const listener of listeners) listener();
        }
        return result;
      }
      const outcome = applyCommand(world, command);
      if (outcome.world !== world) {
        world = { ...outcome.world, desktop: world.desktop };
        saveWorld(store, world);
        for (const listener of listeners) listener();
      }
      return outcome.result;
    },
  };
};
