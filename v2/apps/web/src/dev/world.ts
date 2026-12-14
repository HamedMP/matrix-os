import { simulatedWorlds, type SimulatedWorldName } from "@mos/client/simulated";

const storageKey = "mos.world";

const isWorldName = (value: string | null): value is SimulatedWorldName =>
  value !== null && Object.hasOwn(simulatedWorlds, value);

export const selectedWorldName = (): SimulatedWorldName => {
  const stored = window.localStorage.getItem(storageKey);
  return isWorldName(stored) ? stored : "demo";
};

export const selectWorld = (name: string) => {
  if (!isWorldName(name) || name === selectedWorldName()) return;
  window.localStorage.setItem(storageKey, name);
  window.location.reload();
};
