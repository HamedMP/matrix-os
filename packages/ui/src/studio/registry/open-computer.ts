import { studioHost } from "./studio-host.js";

/** `studio.openComputer(computerId)` (interfaces: WS-6 Teleport, WS-11): opens the computer as a tab (3b.17). */
export function openComputer(computerId: string, title?: string): void {
  studioHost.host.openTab({ kind: "computer", computerId }, { title });
}
