import type { MachineConnection } from "../primitives/primitive-model.js";
import type { StudioComputerIconKind } from "../icon-map.js";

export interface FleetComputer { id: string; label: string; connection: MachineConnection; kind?: StudioComputerIconKind }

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
  /** With exactly one computer, its kind: the status bar shows that kind's icon beside its name. */
  kind?: StudioComputerIconKind;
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
  // Figma section 89 (3435:237907): one computer is named, with its kind for the icon, not counted.
  if (total === 1) {
    const only = computers[0]!;
    return { text: only.label, tone: healthy ? "ok" : "warn", reconnecting, offline: 0, total, healthy, ...(only.kind ? { kind: only.kind } : {}) };
  }
  return { text: plural(total, "computer"), tone: healthy ? "ok" : "warn", reconnecting, offline: 0, total, healthy };
}
