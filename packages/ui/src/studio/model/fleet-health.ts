import type { MachineConnection } from "../primitives/primitive-model.js";

export interface FleetComputer { id: string; label: string; connection: MachineConnection }

export type FleetTone = "ok" | "warn" | "error" | "default";

export interface FleetHealth {
  /** The status-bar health segment ("4 computers", "Main computer offline", "2 computers · Not signed in"). */
  text: string;
  tone: FleetTone;
  /** Separate "1 reconnecting" segment, or null. */
  reconnecting: number;
  offline: number;
  total: number;
  /** True only when at least one computer exists and every one is connected. Never vacuously true. */
  healthy: boolean;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** Fleet health for the status bar and popover (R11). Zero computers is its own state, never healthy. */
export function fleetHealth(computers: readonly FleetComputer[], signedIn: boolean): FleetHealth {
  const total = computers.length;
  const offline = computers.filter((c) => c.connection === "offline" || c.connection === "unavailable");
  const reconnecting = computers.filter((c) => c.connection === "reconnecting").length;
  if (total === 0) {
    return { text: signedIn ? "No computers" : "No computers · Not signed in", tone: "warn", reconnecting: 0, offline: 0, total, healthy: false };
  }
  if (!signedIn) {
    return { text: `${plural(total, "computer")} · Not signed in`, tone: "default", reconnecting, offline: offline.length, total, healthy: false };
  }
  if (offline.length === 1 && total > 0) {
    return { text: `${offline[0]!.label} offline`, tone: "error", reconnecting, offline: 1, total, healthy: false };
  }
  if (offline.length > 1) {
    return { text: `${offline.length} computers offline`, tone: "error", reconnecting, offline: offline.length, total, healthy: false };
  }
  const healthy = reconnecting === 0 && computers.every((c) => c.connection === "connected");
  return { text: plural(total, "computer"), tone: healthy ? "ok" : "warn", reconnecting, offline: 0, total, healthy };
}
