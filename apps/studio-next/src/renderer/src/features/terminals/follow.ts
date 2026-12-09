import { useEffect } from "react";
import { useClient } from "@/platform/client";
import { fixtureActive } from "@/platform/launch";
import { useComputers } from "@/platform/use-computers";
import { followComputer } from "./events";

/**
 * Keeps one fact stream open per reachable Matrix computer while something shows terminals.
 * This Mac's terminals come from herdr-core in Electron, not the gateway.
 */
export function useFollowComputers(): void {
  const client = useClient();
  const { computers } = useComputers();
  const slots = fixtureActive("figma") ? "" : computers.filter((computer) => computer.kind !== "this-mac" && computer.health !== "offline").map((computer) => computer.slot).join(",");
  useEffect(() => {
    if (!slots) return;
    const releases = slots.split(",").map((slot) => followComputer(client, slot));
    return () => { for (const release of releases) release(); };
  }, [client, slots]);
}
