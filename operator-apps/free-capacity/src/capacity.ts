/**
 * The platform's read-only free capacity summary (ENG-735), as the monitor
 * app reads it through `MatrixOS.proxyFetch`. The gateway attaches the read
 * token for this exact URL from `~/system/free-capacity-monitor.json`.
 */
export const CAPACITY_SUMMARY_URL = "https://app.matrix-os.com/internal/free-capacity";
export const POLL_INTERVAL_MS = 60_000;
const MAX_HOSTS = 64;
const MAX_COUNT = 10_000_000;
const MAX_MIB = 1_073_741_824;
const HOST_NAME = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const HOST_STATUS = new Set(["active", "draining", "down"]);

export interface CapacityHost {
  name: string;
  status: string;
  memoryCapacityMib: number;
  admissionCeilingMib: number;
  committedMib: number;
}

export interface CapacitySummary {
  maxRuntimes: number;
  countedOwners: number;
  running: number;
  suspended: number;
  previewsRunning: number;
  hosts: CapacityHost[];
  committedMib: number;
  admissionCeilingMib: number;
  secondHostThreshold: number;
  secondHostRecommended: boolean;
}

export type CapacityLevel = "ok" | "watch" | "add_host";

export interface CapacityView {
  memoryPercent: number;
  thresholdPercent: number;
  ownerPercent: number;
  level: CapacityLevel;
  addHost: boolean;
}

function isCount(value: unknown, max = MAX_COUNT): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max;
}

function parseHost(value: unknown): CapacityHost | null {
  if (!value || typeof value !== "object") return null;
  const host = value as Record<string, unknown>;
  if (typeof host.name !== "string" || !HOST_NAME.test(host.name)) return null;
  if (typeof host.status !== "string" || !HOST_STATUS.has(host.status)) return null;
  if (!isCount(host.memoryCapacityMib, MAX_MIB) || !isCount(host.admissionCeilingMib, MAX_MIB) || !isCount(host.committedMib, MAX_MIB)) {
    return null;
  }
  return {
    name: host.name, status: host.status, memoryCapacityMib: host.memoryCapacityMib,
    admissionCeilingMib: host.admissionCeilingMib, committedMib: host.committedMib,
  };
}

/** The summary, or null for anything that is not one: the answer is rendered, so it is checked field by field. */
export function parseCapacitySummary(value: unknown): CapacitySummary | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  for (const key of ["maxRuntimes", "countedOwners", "running", "suspended", "previewsRunning"] as const) {
    if (!isCount(raw[key])) return null;
  }
  if (!isCount(raw.committedMib, MAX_MIB * MAX_HOSTS) || !isCount(raw.admissionCeilingMib, MAX_MIB * MAX_HOSTS)) return null;
  if (typeof raw.secondHostThreshold !== "number" || !(raw.secondHostThreshold > 0 && raw.secondHostThreshold <= 1)) return null;
  if (typeof raw.secondHostRecommended !== "boolean") return null;
  if (!Array.isArray(raw.hosts) || raw.hosts.length > MAX_HOSTS) return null;
  const hosts = raw.hosts.map(parseHost);
  if (hosts.some((host) => host === null)) return null;
  return {
    maxRuntimes: raw.maxRuntimes as number,
    countedOwners: raw.countedOwners as number,
    running: raw.running as number,
    suspended: raw.suspended as number,
    previewsRunning: raw.previewsRunning as number,
    hosts: hosts as CapacityHost[],
    committedMib: raw.committedMib as number,
    admissionCeilingMib: raw.admissionCeilingMib as number,
    secondHostThreshold: raw.secondHostThreshold,
    secondHostRecommended: raw.secondHostRecommended,
  };
}

function percent(part: number, whole: number): number {
  if (whole <= 0) return 100;
  return Math.min(100, Math.floor((part / whole) * 100));
}

/** The platform decides whether a second host is needed; the app only shows how close it is. */
export function describeCapacity(summary: CapacitySummary): CapacityView {
  const memoryPercent = percent(summary.committedMib, summary.admissionCeilingMib);
  const thresholdPercent = Math.round(summary.secondHostThreshold * 100);
  const ownerPercent = percent(summary.countedOwners, summary.maxRuntimes);
  const level: CapacityLevel = summary.secondHostRecommended
    ? "add_host"
    : memoryPercent >= thresholdPercent - 15 || ownerPercent >= 80 ? "watch" : "ok";
  return { memoryPercent, thresholdPercent, ownerPercent, level, addHost: summary.secondHostRecommended };
}

export function formatGiB(mib: number): string {
  return `${(mib / 1024).toFixed(mib >= 10 * 1024 ? 0 : 1)} GiB`;
}
