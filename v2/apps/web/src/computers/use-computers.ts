import { hostComputers, type ComputersPort } from "@mos/client";
import type { Computer, ComputerId } from "@mos/contracts";
import { useSyncExternalStore } from "react";

import { useTerminals } from "../world";

export const computersPort = (): ComputersPort => hostComputers();

export const useComputers = () => {
  const port = computersPort();
  return useSyncExternalStore(port.subscribe, port.snapshot);
};

export const isRemoteComputer = (computerId: ComputerId | string) =>
  computersPort()
    .snapshot()
    .computers.some((computer) => computer.id === computerId);

export const useTerminalsFor = (computer: Computer) => {
  const local = useTerminals();
  const state = useComputers();
  if (computer.isThisComputer || !state.computers.some((entry) => entry.id === computer.id)) return local;
  return computersPort().terminals(computer.id) ?? local;
};
