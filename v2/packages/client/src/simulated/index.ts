import {
  ComputerId,
  defaultDesktopPreferences,
  type AgentInstallation,
  type ComputerId as ComputerKey,
} from "@mos/contracts";
import { hostChats } from "../chat/index.ts";
import { listPortAgents } from "../agent-list.ts";
import { hostFiles } from "../files/index.ts";
import type { FilesPort } from "../files/port.ts";
import type { WorldSnapshot } from "../index.ts";
import { hostTerminals } from "../local/index.ts";
import type { TerminalsPort } from "../local/port.ts";
import { defaultApps, simulatedApps } from "./apps.ts";
import { applyCommand, type LibraryClient } from "./commands.ts";
import { browserDesktopStorage, createDesktopPreferences } from "./desktop.ts";
import { browserStorage, loadWorld, saveWorld, type WorldStorage } from "./storage.ts";

export type { WorldStorage } from "./storage.ts";

const cmp = (slug: string) => ComputerId.parse(`cmp_${slug}`);

const emptyWorld: WorldSnapshot = {
  desktop: defaultDesktopPreferences,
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

export const freshInstallWorld: WorldSnapshot = { ...emptyWorld, appInstallations: defaultApps(emptyWorld) };

type SimulatedOptions = {
  readonly seed?: WorldSnapshot;
  readonly storage?: WorldStorage | null;
  readonly desktopStorage?: WorldStorage | null;
  readonly files?: FilesPort;
  readonly terminals?: TerminalsPort;
  readonly agentInstallations?: Readonly<Partial<Record<ComputerKey, readonly AgentInstallation[]>>>;
};

export const createSimulatedClient = ({
  seed = freshInstallWorld,
  storage,
  desktopStorage = storage === null ? null : undefined,
  files = hostFiles(),
  terminals = hostTerminals(),
  agentInstallations,
}: SimulatedOptions = {}): LibraryClient => {
  const store = storage === null ? undefined : (storage ?? browserStorage());
  const listeners = new Set<() => void>();
  const desktop = createDesktopPreferences(
    desktopStorage === null ? undefined : (desktopStorage ?? browserDesktopStorage()),
  );
  const loaded = loadWorld(store, seed);
  const preferences = desktop.snapshot();
  let world: WorldSnapshot = loaded.desktop === preferences ? loaded : { ...loaded, desktop: preferences };
  if (!world.appInstallations) world = { ...world, appInstallations: defaultApps(world) };
  const publish = (next: WorldSnapshot) => {
    world = next;
    saveWorld(store, world);
    for (const listener of listeners) listener();
  };
  return {
    chats: hostChats,
    files,
    terminals,
    apps: simulatedApps(
      () => world,
      (appInstallations) => publish({ ...world, appInstallations }),
      files,
      terminals,
    ),
    listAgents: async (computerId) => agentInstallations?.[computerId] ?? listPortAgents(terminals, computerId),
    snapshot: () => world,
    subscribe: (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    dispatch: (command, discovered) => {
      if (command.type === "updateDesktopPreferences" || command.type === "undoDesktopPreferences") {
        const result = desktop.dispatch(command);
        if (result.ok) {
          world = { ...world, desktop: desktop.snapshot() };
          for (const listener of listeners) listener();
        }
        return result;
      }
      const outcome = applyCommand(world, command, discovered);
      if (outcome.world !== world) publish(outcome.world);
      return outcome.result;
    },
  };
};
