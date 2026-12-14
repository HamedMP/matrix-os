import { UpdateRemoteComputer, type CommandResult, type LibraryCommandInput } from "@mos/contracts";

import { listPortAgents } from "../agent-list.ts";
import type { MatrixClient, WorldSnapshot } from "../index.ts";
import type { LibraryClient } from "../simulated/commands.ts";
import { isLiveSpaceId, liveAdditions } from "./live.ts";
import type { ComputersPort, ComputersState } from "./port.ts";

const notFound: CommandResult = { ok: false, error: "not-found" };

const targetsLiveSpace = (command: LibraryCommandInput) => {
  if ("spaceId" in command && typeof command.spaceId === "string") return isLiveSpaceId(command.spaceId);
  if ((command.type === "updateSpace" || command.type === "deleteSpace") && typeof command.id === "string")
    return isLiveSpaceId(command.id);
  return false;
};

export const withComputers = (client: LibraryClient, computers: ComputersPort): MatrixClient => {
  let cache: { base: WorldSnapshot; state: ComputersState; world: WorldSnapshot } | null = null;

  const snapshot = () => {
    const base = client.snapshot();
    const state = computers.snapshot();
    if (cache && cache.base === base && cache.state === state) return cache.world;
    const remote = new Set<string>(state.computers.map((computer) => computer.id));
    const added = liveAdditions(state);
    const world: WorldSnapshot = {
      ...base,
      computers: [...base.computers.filter((computer) => !remote.has(computer.id)), ...added.computers],
      sessions: [...base.sessions, ...added.sessions],
      spaces: [...base.spaces, ...added.spaces],
    };
    cache = { base, state, world };
    return world;
  };

  return {
    ...client,
    snapshot,
    listAgents: (computerId) =>
      computers.snapshot().computers.some((computer) => computer.id === computerId)
        ? listPortAgents(computers.terminals(computerId), computerId)
        : client.listAgents(computerId),
    subscribe: (onChange) => {
      const stopBase = client.subscribe(onChange);
      const stopComputers = computers.subscribe(onChange);
      return () => {
        stopBase();
        stopComputers();
      };
    },
    dispatch: (command) => {
      if (command.type === "updateDesktopPreferences" || command.type === "undoDesktopPreferences")
        return client.dispatch(command);
      if (targetsLiveSpace(command)) return notFound;
      if (command.type === "updateComputer") {
        const remote = computers.snapshot().computers.some((computer) => computer.id === command.id);
        const { type: _type, ...rest } = command;
        const change = UpdateRemoteComputer.safeParse(rest);
        if (remote && !change.success) return { ok: false, error: "invalid" };
        if (remote && change.success) {
          computers.update(change.data).catch((error: unknown) => {
            if (!(error instanceof Error)) throw error;
            console.error("computers: could not save the change", error.message);
          });
          return { ok: true };
        }
      }
      return client.dispatch(
        command,
        computers.snapshot().computers.map((computer) => computer.id),
      );
    },
  };
};
