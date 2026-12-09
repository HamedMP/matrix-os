import { useEffect } from "react";
import { useClient } from "@/platform/client";
import { fixtureActive } from "@/platform/launch";
import { useComputers } from "@/platform/use-computers";
import { followComputer } from "./events";
import { localBridge, THIS_MAC, useFollowLocal } from "./local";

/**
 * Keeps one fact stream open per reachable Matrix computer while something shows terminals.
 * This Mac's terminals come from herdr-core in Electron, not the gateway.
 */
export function useFollowComputers(): void {
  const client = useClient();
  const { computers } = useComputers();
  const slots = fixtureActive("figma") ? "" : computers.filter((computer) => computer.kind !== "this-mac" && computer.health !== "offline").map((computer) => computer.slot).join(",");
  // This Mac: the app's herdr-core through Electron main, under the inventory's This Mac (or a local one).
  const thisMac = fixtureActive("figma") || !localBridge() ? null : computers.find((computer) => computer.kind === "this-mac")?.slot ?? THIS_MAC;
  useFollowLocal(thisMac);
  useEffect(() => {
    if (!slots) return;
    const releases = slots.split(",").map((slot) => followComputer(client, slot));
    return () => { for (const release of releases) release(); };
  }, [client, slots]);
}
