import type { WorldSnapshot } from "@mos/client";
import { ComputerId } from "@mos/contracts";

import { isRemoteComputer } from "./use-computers";

export const focusedRemote = (pathname: string, world: WorldSnapshot) => {
  const match = /^\/computers\/(cmp_[a-z0-9-]{1,64})$/.exec(pathname);
  const id = ComputerId.safeParse(match?.[1]);
  if (!id.success || !isRemoteComputer(id.data)) return undefined;
  const computer = world.computers.find((candidate) => candidate.id === id.data);
  return computer?.reachability === "online" ? computer : undefined;
};
