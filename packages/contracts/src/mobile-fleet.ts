import { z } from "zod/v4";

/**
 * M17 mission control on phones: the fleet strip (M17.0 `3325:219386`) on top of
 * Needs you (M17.1) and the Fleet screen (M17.2 `3326:219827`), shared by Native
 * and Web Mobile.
 *
 * swarm-stub: mirrors WS-4's `FleetSnapshotSchema` (`@matrix-os/contracts/agents-mission`,
 * draft #4264, `agents.fleet.get`) field for field, read leniently. Replace with
 * the producer's schema when it lands (D23).
 */
const Timestamp = z.string().max(40);
const Pct = z.number().min(0).max(100).nullable();

export const MobileFleetComputerSchema = z.object({
  computerId: z.string().min(1).max(128),
  name: z.string().max(64),
  state: z.enum(["ok", "busy", "saturated", "offline"]),
  cpuPct: Pct,
  ramPct: Pct,
  lastSeenAt: Timestamp.nullable(),
  queuedCount: z.number().int().nonnegative(),
  saturatedSince: Timestamp.nullable(),
});
export type MobileFleetComputer = z.infer<typeof MobileFleetComputerSchema>;

export const MobileFleetAccountSchema = z.object({
  accountId: z.string().min(1).max(128),
  harness: z.string().max(32),
  label: z.string().max(64),
  level: z.enum(["ok", "warn", "critical", "out"]),
  fiveHourPct: Pct,
  weeklyPct: Pct,
  resetsAt: Timestamp.nullable(),
  weeklyResetsAt: Timestamp.nullable(),
  agentCount: z.number().int().nonnegative(),
  runOutEstimate: z.string().max(60).nullable(),
  observedAt: Timestamp,
  stale: z.boolean(),
});
export type MobileFleetAccount = z.infer<typeof MobileFleetAccountSchema>;

export const MobileFleetSnapshotSchema = z.object({
  computers: z.array(MobileFleetComputerSchema).max(64),
  accounts: z.array(MobileFleetAccountSchema).max(32),
  creditMinor: z.number().int().nonnegative().nullable(),
  creditLimitMinor: z.number().int().nonnegative().nullable(),
  agents: z.array(z.unknown()).max(64),
  limits: z.array(z.unknown()).max(8),
  warning: z.boolean(),
  observedAt: Timestamp,
});
export type MobileFleetSnapshot = z.infer<typeof MobileFleetSnapshotSchema>;

export type FleetTone = "online" | "waiting" | "attention" | "offline";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function shortAge(iso: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}

/** "3 computers · 4 accounts". */
export function fleetSubtitle(snapshot: MobileFleetSnapshot): string {
  return `${plural(snapshot.computers.length, "computer", "computers")} · ${plural(snapshot.accounts.length, "account", "accounts")}`;
}

/** "CPU 31% · RAM 44%", "… · 3 heavy jobs queued", "Last seen 12m ago", or "Load unknown" (never 0). */
export function fleetComputerLine(computer: MobileFleetComputer, now: number): string {
  if (computer.state === "offline") return computer.lastSeenAt ? `Last seen ${shortAge(computer.lastSeenAt, now)}` : "Offline";
  if (computer.cpuPct === null && computer.ramPct === null) return "Load unknown";
  const load = [computer.cpuPct === null ? null : `CPU ${Math.round(computer.cpuPct)}%`, computer.ramPct === null ? null : `RAM ${Math.round(computer.ramPct)}%`];
  const queued = computer.queuedCount > 0 ? plural(computer.queuedCount, "heavy job queued", "heavy jobs queued") : null;
  return [...load, queued].filter(Boolean).join(" · ");
}

export function fleetComputerStatus(computer: MobileFleetComputer): { word: string; tone: FleetTone } {
  switch (computer.state) {
    case "ok": return { word: "Online", tone: "online" };
    case "busy": return { word: "Busy", tone: "waiting" };
    case "saturated": return { word: "Saturated", tone: "waiting" };
    case "offline": return { word: "Offline", tone: "offline" };
  }
}

/** "92% · resets 48m", "71% · resets Thu", or "Not reported" when the provider gave nothing. */
export function fleetAccountWindow(pct: number | null, resetsAt: string | null, now: number): string {
  if (pct === null) return "Not reported";
  const used = `${Math.round(pct)}%`;
  if (!resetsAt) return used;
  const minutes = Math.max(0, Math.round((Date.parse(resetsAt) - now) / 60_000));
  const when = minutes < 60 ? `${minutes}m`
    : minutes < 24 * 60 ? `${Math.round(minutes / 60)}h`
    : new Intl.DateTimeFormat("en-US", { weekday: "short" }).format(new Date(resetsAt));
  return `${used} · resets ${when}`;
}

/** The badge on an account running low: "92% used", or "Out of usage". */
export function fleetAccountBadge(account: MobileFleetAccount): string | null {
  if (account.level === "out") return "Out of usage";
  if (account.level === "ok") return null;
  const used = Math.max(account.fiveHourPct ?? 0, account.weeklyPct ?? 0);
  return `${Math.round(used)}% used`;
}

/** Agents on accounts that are low or out: "Move 3 agents". */
export function fleetMoveCount(snapshot: MobileFleetSnapshot): number {
  return snapshot.accounts.filter((account) => account.level !== "ok").reduce((sum, account) => sum + account.agentCount, 0);
}

export interface FleetChip {
  id: string;
  label: string;
  tone: FleetTone;
  /** Accounts show their harness logo instead of a dot. */
  harness?: string;
}

/** The first word of a computer name: "Main computer" → "Main", "build-server" → "build". */
function shortName(name: string): string {
  return name.split(/[\s-]/)[0] || name;
}

/** M/Fleet strip: one chip per computer, then one per account. */
export function fleetStripChips(snapshot: MobileFleetSnapshot): FleetChip[] {
  const computers = snapshot.computers.map((computer): FleetChip => {
    const name = shortName(computer.name);
    if (computer.state === "offline") return { id: computer.computerId, label: `${name} Offline`, tone: "offline" };
    const cpu = computer.cpuPct === null ? "?" : `${Math.round(computer.cpuPct)}%`;
    const queued = computer.queuedCount > 0 ? ` · ${computer.queuedCount} queued` : "";
    return { id: computer.computerId, label: `${name} ${cpu}${queued}`, tone: computer.state === "saturated" ? "attention" : "online" };
  });
  const accounts = snapshot.accounts.map((account): FleetChip => {
    const used = Math.max(account.fiveHourPct ?? 0, account.weeklyPct ?? 0);
    const label = account.level === "out" ? "Out" : account.fiveHourPct === null && account.weeklyPct === null ? "?" : `${Math.round(account.level === "ok" ? account.fiveHourPct ?? used : used)}%`;
    return { id: account.accountId, label, tone: account.level === "ok" ? "online" : "attention", harness: account.harness };
  });
  return [...computers, ...accounts];
}
