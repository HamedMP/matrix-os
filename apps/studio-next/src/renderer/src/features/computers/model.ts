import type { PillTone } from "@matrix-os/studio-ui";
import type { StudioComputer } from "@/platform/computers";
import type { SessionRow } from "@/platform/feature";
import type { Capacity, CheckState, ComputeNode, ComputeOs, Readiness } from "./api";

/** Pure view models for the computers journey (3f.2, 3b.17, 3g.8, 87.x). No React, no I/O. */

export function formatBytes(bytes: number): string {
  const units: Array<[number, string]> = [[1e12, "TB"], [1e9, "GB"], [1e6, "MB"]];
  for (const [size, unit] of units) {
    if (bytes >= size) {
      const value = bytes / size;
      const rounded = value >= 100 ? Math.round(value) : Math.round(value * 10) / 10;
      return `${rounded} ${unit}`;
    }
  }
  return `${Math.round(bytes / 1e3)} KB`;
}

export function relativeTime(iso: string | null, now: number): string {
  if (!iso) return "never";
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "never";
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

export const OS_NAME: Record<ComputeOs, string> = { linux: "Linux", macos: "macOS", windows_wsl: "Windows (WSL2)", raspberry_pi: "Raspberry Pi" };

/** "6.2 / 8 GB free (77%)", "PSI 0.4%", "Load 0.6 / 4c", "142 GB free" (87.3). */
export function capacityChips(capacity: Capacity | null): string[] {
  if (!capacity) return [];
  const { memory, pressure, cpu, disk } = capacity;
  const freePct = memory.totalBytes > 0 ? Math.round((memory.availableBytes / memory.totalBytes) * 100) : 0;
  const free = formatBytes(memory.availableBytes).replace(/ GB$/, "");
  const pressureChip = pressure.kind === "linux_psi" && pressure.someAvg10 !== undefined
    ? `PSI ${pressure.someAvg10}%`
    : pressure.kind === "macos_level" && pressure.macosLevel ? `Pressure: ${pressure.macosLevel}` : "Pressure: unknown";
  return [`${free} / ${formatBytes(memory.totalBytes)} free (${freePct}%)`, pressureChip, `Load ${round1(cpu.load1m)} / ${cpu.cores}c`, `${formatBytes(disk.freeBytes)} free`];
}

const round1 = (value: number) => (Math.round(value * 10) / 10).toString();

const TRANSPORT_NAME: Record<string, string> = { tailscale: "Tailscale", ssh: "SSH", desktop_link: "Direct", tunnel: "Tunnel" };
export function transportLabel(node: Pick<ComputeNode, "transport" | "latencyMs">): string {
  const name = TRANSPORT_NAME[node.transport] ?? "Direct";
  return node.latencyMs === null ? name : `${name} · ${node.latencyMs} ms`;
}

export function nodeStatus(node: ComputeNode): { label: string; tone: PillTone } {
  if (!node.online) return { label: "Offline", tone: "neutral" };
  if (node.capacity?.pressureLevel === "critical") return { label: "Paused (RAM)", tone: "needs-you" };
  if (node.runningAgents) return { label: `${node.runningAgents} ${node.runningAgents === 1 ? "agent" : "agents"}`, tone: "done" };
  if (node.profile === "low_ram" && node.capacity) return { label: `Cap: ${node.capacity.maxConcurrentAgents} ${node.capacity.maxConcurrentAgents === 1 ? "agent" : "agents"}`, tone: "info" };
  return { label: "Online", tone: "done" };
}

/** The quiet line under the capacity chips (87.3): what needs you first, else the node's settings and version. */
export function nodeFootnote(node: ComputeNode): string {
  if (node.reclaimableBytes) return `${formatBytes(node.reclaimableBytes)} reclaimable in Needs you.`;
  const parts: string[] = [];
  if (node.profile === "low_ram") parts.push("Low-RAM mode");
  if (node.hasBrowser) parts.push("Browser on");
  else if (node.profile === "low_ram") parts.push("Browser off");
  if (node.keepAwakeOnAc) parts.push("Keep awake on AC");
  parts.push(node.updateAvailable ? `Update v${node.updateAvailable}` : `v${node.agentVersion}`);
  return parts.join(" · ");
}

export function osLine(node: ComputeNode): string {
  return [node.osLabel ?? OS_NAME[node.os], node.hardwareLabel ?? node.arch, "Free"].join(" · ");
}

export function runningSummary(count: number): string {
  if (count === 0) return "Nothing running";
  return `${count} ${count === 1 ? "session" : "sessions"}`;
}

export type CardState = "connected" | "reconnecting" | "offline";
export type CardAction = "retry" | "remove" | "update" | "terminal" | null;
export interface ComputerCard {
  id: string;
  name: string;
  badge: "Matrix" | "Local" | "SSH" | "Node";
  state: CardState;
  kind: StudioComputer["kind"] | "node";
  columns: Array<{ label: string; value: string }>;
  action: CardAction;
  slot: string | null;
  node: ComputeNode | null;
}

const STATE: Record<StudioComputer["health"], CardState> = { online: "connected", reconnecting: "reconnecting", offline: "offline" };

/** 3f.2: platform computers (by runtime slot) first, then the machines paired with matrix-node. */
const IMAGE_FILE = /\.(zst|img|iso|qcow2|raw|vhdx?|vmdk|gz|xz|tar)$/i;

/**
 * A node's name as people read it. A host that kept its install image's file name
 * ("Ubuntu-noble-latest-amd64-base.zst") reads as "Ubuntu 24.04 node" instead.
 */
export function nodeName(node: Pick<ComputeNode, "displayName" | "osLabel" | "os">): string {
  const name = node.displayName.trim();
  if (name && !IMAGE_FILE.test(name)) return name;
  return `${node.osLabel ?? OS_NAME[node.os]} node`;
}

export function computerCards(computers: readonly StudioComputer[], nodes: readonly ComputeNode[], rows: readonly SessionRow[], now: number): ComputerCard[] {
  const running = (slot: string) => rows.filter((row) => row.computer === slot && row.status !== "offline").length;
  const fromInventory = computers.map<ComputerCard>((computer) => {
    const state = STATE[computer.health];
    const badge = computer.kind === "this-mac" ? "Local" : computer.kind === "ssh" || computer.kind === "offline-laptop" ? "SSH" : "Matrix";
    return {
      id: `slot:${computer.slot}`,
      name: computer.label,
      badge,
      state,
      kind: computer.kind,
      columns: [
        { label: "Where", value: computer.kind === "cloud" ? "Matrix cloud" : computer.kind === "this-mac" ? "This device" : computer.meta || "SSH" },
        { label: "Version", value: "Not reported" },
        state === "connected" ? { label: "Running", value: runningSummary(running(computer.slot)) } : { label: "Status", value: state === "reconnecting" ? "Reconnecting" : "Offline" },
      ],
      action: state === "reconnecting" ? "retry" : state === "offline" && computer.slot !== "primary" ? "remove" : null,
      slot: computer.slot,
      node: null,
    };
  });
  const fromNodes = nodes.map<ComputerCard>((node) => ({
    id: `node:${node.id}`,
    name: nodeName(node),
    badge: "Node",
    state: node.online ? "connected" : "offline",
    kind: "node",
    columns: [
      { label: "Where", value: `${node.osLabel ?? OS_NAME[node.os]} · ${node.arch}` },
      { label: "Host agent", value: node.updateAvailable ? `${node.agentVersion} · update ready` : node.agentVersion },
      node.online ? { label: "Running", value: node.runningAgents ? `${node.runningAgents} ${node.runningAgents === 1 ? "agent" : "agents"}` : "Nothing running" } : { label: "Last seen", value: relativeTime(node.lastSeenAt, now) },
    ],
    action: !node.online ? "remove" : node.updateAvailable ? "update" : null,
    slot: null,
    node,
  }));
  return [...fromInventory, ...fromNodes];
}

export interface ReadinessRow { id: string; title: string; detail: string; state: CheckState; pill: { label: string; tone: PillTone } }
const PILL: Record<CheckState, { label: string; tone: PillTone }> = {
  ok: { label: "Done", tone: "done" }, running: { label: "Checking…", tone: "info" }, pending: { label: "Waiting", tone: "neutral" }, failed: { label: "Failed", tone: "failed" },
};
const IDLE_DETAIL: Record<CheckState, string> = { ok: "Checked", running: "Checking", pending: "Waits for the first heartbeat", failed: "Failed" };

/** 87.2 "Readiness checks": numbered, with what the check saw or what it waits for. */
export function readinessRows(readiness: Readiness): ReadinessRow[] {
  return readiness.checks.map((check, index) => ({
    id: check.id,
    title: `${index + 1}. ${check.label}`,
    detail: check.detail ?? IDLE_DETAIL[check.state],
    state: check.state,
    pill: PILL[check.state],
  }));
}

export const READINESS_DONE = (readiness: Readiness | null) => Boolean(readiness && readiness.checks.every((check) => check.state === "ok"));
