import type { StudioComputer } from "./mobile.js";

/** M12.4 Computers (`3233:10646`) rows, shared by Native and Web Mobile. */
export type SettingsComputerState = "online" | "starting" | "asleep" | "retrying" | "offline";

export interface SettingsComputer {
  id: string;
  label: string;
  kind: StudioComputer["kind"];
  state: SettingsComputerState;
  /** "free" for a free cloud computer; absent when the inventory does not say. */
  plan?: "free";
  /** The reconnect attempt the computer reports while retrying. */
  retryCount?: number;
  /** Epoch ms of the last contact, for an offline computer. */
  lastSeenAt?: number | null;
}

export type SettingsComputerTone = "online" | "waiting" | "offline";

const STATE_OF: Record<StudioComputer["availability"], SettingsComputerState> = {
  available: "online",
  starting: "starting",
  unavailable: "offline",
};

const KIND_DETAIL: Record<SettingsComputer["kind"], string> = {
  customer: "Matrix cloud",
  preview: "Preview computer",
  owned: "Paired",
  self_hosted: "Self-hosted",
};

/**
 * A computer from the inventory as a Settings row.
 * swarm-stub: WS-15 asleep/retry/plan fields. The inventory has none yet, so the state comes from availability alone.
 */
export function settingsComputerOf(computer: Pick<StudioComputer, "id" | "label" | "kind" | "availability">): SettingsComputer {
  return { id: computer.id, label: computer.label, kind: computer.kind, state: STATE_OF[computer.availability] };
}

/** The word beside the dot: asleep and retrying are blue and never read as Offline (MB-P1). */
export function settingsComputerStatus(computer: SettingsComputer): { word: string; tone: SettingsComputerTone } {
  switch (computer.state) {
    case "online": return { word: "Online", tone: "online" };
    case "starting": return { word: "Starting", tone: "waiting" };
    case "asleep": return { word: "Asleep", tone: "waiting" };
    case "retrying": return { word: computer.retryCount ? `Retry ${computer.retryCount}` : "Retrying", tone: "waiting" };
    case "offline": return { word: "Offline", tone: "offline" };
  }
}

/** "Matrix cloud", "Free · sleeps when idle", "Paired · last seen 3d ago". The caller formats the last-seen time. */
export function settingsComputerDetail(computer: SettingsComputer, lastSeen: (at: number) => string): string {
  const parts = [computer.plan === "free" ? "Free" : KIND_DETAIL[computer.kind]];
  if (computer.state === "asleep") parts.push("sleeps when idle");
  if (computer.state === "offline" && computer.lastSeenAt) parts.push(`last seen ${lastSeen(computer.lastSeenAt)}`);
  return parts.join(" · ");
}

/** "5 computers · 1 free cloud computer". */
export function settingsComputersSubtitle(computers: readonly SettingsComputer[]): string {
  const total = `${computers.length} ${computers.length === 1 ? "computer" : "computers"}`;
  const free = computers.filter((computer) => computer.plan === "free").length;
  return free > 0 ? `${total} · ${free} free cloud ${free === 1 ? "computer" : "computers"}` : total;
}
