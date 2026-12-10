import type { ComputeIssueKind, ComputeNode, ComputeOs, InstallCommandRequest, PendingEnrollment, ReadinessCheck } from "@matrix-os/contracts/compute-nodes";
import type { PillTone } from "../studio/primitives/primitive-model.js";

/** Pure view-model for section 87.1-87.4, shared by Web Desktop, Web Canvas and Electron Desktop. */

/** The OS family a node reports; shown when it sent no version label. */
export const OS_NAME: Record<ComputeOs, string> = { linux: "Linux", macos: "macOS", windows_wsl: "Windows (WSL)", raspberry_pi: "Raspberry Pi" };

export const OS_OPTIONS: ReadonlyArray<{ id: ComputeOs; label: string; detail: string }> = [
  { id: "linux", label: "Linux", detail: "x86_64 · arm64" },
  { id: "macos", label: "macOS", detail: "macOS 13+" },
  { id: "windows_wsl", label: "Windows", detail: "WSL2" },
  { id: "raspberry_pi", label: "Raspberry Pi", detail: "arm64 / armv7 · 512 MB+" },
];

export const PREFLIGHT_CHECKS = ["OS and arch (static musl)", "Read-only /usr safe", "Init detection", "RAM and disk", "No system writes without confirmation"] as const;
export const INSTALL_OPTIONS_HINT = "# Options: --dry-run · --user · --tarball-file";

export const DEFAULT_INSTALL_REQUEST: InstallCommandRequest = { os: "linux", footprint: "lightweight", transport: "tailscale", browserSidecar: false, keepAwake: true };

/** `matrix join ssh://…` for "Push via SSH": the same pairing code, run from this computer. */
export function pushViaSshCommand(userCode: string, request: InstallCommandRequest): string {
  return `matrix join ssh://user@host --pair ${userCode}${request.footprint === "full" ? " --full" : ""}${request.browserSidecar ? " --browser" : ""}`;
}

const GB = 1e9;

/** "8 GB", "1.1 TB", "512 MB". */
export function formatBytes(bytes: number): string {
  if (bytes >= 1e12) return `${(bytes / 1e12).toFixed(1).replace(/\.0$/, "")} TB`;
  if (bytes >= GB) return `${Math.round(bytes / GB)} GB`;
  return `${Math.round(bytes / 1e6)} MB`;
}

function gb1(bytes: number): string {
  return (bytes / GB).toFixed(1).replace(/\.0$/, "");
}

/** `SHA256:9f8a…4c21`: enough to compare with the terminal, short enough to read. */
export function shortFingerprint(fingerprint: string): string {
  const body = fingerprint.replace(/^SHA256:/, "");
  return body.length <= 10 ? fingerprint : `SHA256:${body.slice(0, 4)}…${body.slice(-4)}`;
}

/** "13:42" until the code expires; "Expired" after. */
export function expiresIn(expiresAt: string, now: number): string {
  const left = Math.max(0, Math.floor((Date.parse(expiresAt) - now) / 1000));
  if (left === 0) return "Expired";
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
}

const TRANSPORT_LABEL = { tailscale: "Tailscale", ssh: "SSH", desktop_link: "Direct", tunnel: "Tunnel" } as const;

/** The approval card's handshake pill (87.2); null means nothing checked it yet. */
export function handshakePill(pending: PendingEnrollment): { tone: PillTone; label: string } {
  if (pending.handshakeVerified === null) return { tone: "neutral", label: "Handshake unknown" };
  return pending.handshakeVerified ? { tone: "done", label: "Handshake verified" } : { tone: "needs-you", label: "Handshake pending" };
}

/** The mono identity block on the approval card (87.2). */
export function hostIdentityLines(pending: PendingEnrollment): string[] {
  return [
    `${pending.hostname} · ${pending.osLabel ?? "Unknown OS version"} · ${pending.arch}`,
    `${pending.cpuCores ?? "Unknown"} cores · ${formatBytes(pending.ramBytes)} RAM · ${formatBytes(pending.diskFreeBytes)} free`,
    `${shortFingerprint(pending.fingerprint)} (Ed25519)`,
    `${TRANSPORT_LABEL[pending.transport]}${pending.reachAddress ? ` · ${pending.reachAddress}` : ""}`,
  ];
}

export const READINESS_TITLES: Record<ReadinessCheck["id"], string> = {
  transport: "Transport", identity: "Non-root identity", engine: "Terminal engine", capacity: "Capacity stream", power: "Power guard",
};

export function readinessPill(state: ReadinessCheck["state"]): { tone: PillTone; label: string } {
  if (state === "ok") return { tone: "done", label: "Done" };
  if (state === "running") return { tone: "info", label: "Checking…" };
  if (state === "failed") return { tone: "failed", label: "Failed" };
  return { tone: "neutral", label: "Waiting" };
}

/** The pairing ends once every check has settled (ok or failed). */
export function readinessSettled(checks: readonly ReadinessCheck[]): boolean {
  return checks.every((check) => check.state === "ok" || check.state === "failed");
}

/** "6.2 / 8 GB free (77%)", "PSI 0.4%", "Load 0.6 / 4c", "142 GB free" (87.3). */
export function capacityChips(node: ComputeNode): string[] {
  const capacity = node.capacity;
  if (!capacity) return [];
  const { memory, pressure, cpu, disk } = capacity;
  const freePct = memory.totalBytes > 0 ? Math.round((memory.availableBytes / memory.totalBytes) * 100) : 0;
  const pressureChip = pressure.kind === "linux_psi"
    ? `PSI ${capacity.pressureLevel === "ok" ? "" : "some "}${Number(pressure.someAvg10.toFixed(1))}%`
    : pressure.kind === "macos_level" ? `Pressure: ${pressure.macosLevel}` : "Pressure: unknown";
  return [
    `${gb1(memory.availableBytes)} / ${Math.round(memory.totalBytes / GB)} GB free (${freePct}%)`,
    pressureChip,
    `Load ${cpu.load1m.toFixed(1)} / ${cpu.cores}c`,
    `${formatBytes(disk.freeBytes)} free`,
  ];
}

/** The status pill at the top right of a computer card (87.3). */
export function nodeStatusPill(node: ComputeNode): { tone: PillTone; label: string } {
  if (!node.online) return { tone: "neutral", label: "Offline" };
  if (node.capacity?.pressureLevel === "critical") return { tone: "needs-you", label: "Paused (RAM)" };
  if (node.runningAgents !== null && node.runningAgents > 0) return { tone: "done", label: `${node.runningAgents} ${node.runningAgents === 1 ? "agent" : "agents"}` };
  if (node.profile !== null && node.profile !== "standard" && node.capacity) return { tone: "info", label: `Cap: ${node.capacity.maxConcurrentAgents} ${node.capacity.maxConcurrentAgents === 1 ? "agent" : "agents"}` };
  return { tone: "done", label: "Online" };
}

/** "Tailscale · 22 ms", "SSH (ed25519) · 18 ms", "Direct · 4 ms". */
export function nodeReachLabel(node: ComputeNode): string {
  const transport = node.transport === "ssh" ? "SSH (ed25519)" : TRANSPORT_LABEL[node.transport];
  return node.latencyMs === null ? transport : `${transport} · ${node.latencyMs} ms`;
}

/** "Ubuntu 24.04 · Laptop · Free" (or the observed family, "Linux · Free"). Compute nodes are free; a full host counts toward the 3 included. */
export function nodeSubtitle(node: ComputeNode): string {
  return [node.osLabel ?? OS_NAME[node.os], node.hardwareLabel, node.footprint === "lightweight" ? "Free" : "Full host"].filter(Boolean).join(" · ");
}

/** The muted footer line: the one thing worth knowing about this machine. */
export function nodeFooter(node: ComputeNode): string {
  if (node.capacity?.pressureLevel === "critical" && node.reclaimableBytes) return `${gb1(node.reclaimableBytes)} GB reclaimable in Needs you.`;
  if (node.profile === "low_ram") return `Low-RAM mode · Browser ${node.hasBrowser ? "on" : "off"}`;
  const parts: string[] = [];
  if (node.hasBrowser) parts.push("Browser on");
  if (node.keepAwakeOnAc) parts.push("Keep awake on AC");
  parts.push(node.updateAvailable ? `Update v${node.updateAvailable}` : `v${node.agentVersion}`);
  return parts.join(" · ");
}

export type IssueAction = "copy_fix" | "retry_lan" | "verify" | "use_main" | "keep_off" | "move_jobs" | "rescan";

export interface IssueCopy {
  tag: string;
  tone: PillTone;
  title: (name: string) => string;
  primary: IssueAction;
  secondary: IssueAction | null;
}

/** One plain diagnosis and one fix per failure (87.4, spec 2798 §8). */
export const ISSUE_COPY: Record<ComputeIssueKind, IssueCopy> = {
  nat_unreachable: { tag: "Behind NAT", tone: "failed", title: (name) => `Can't reach ${name}`, primary: "copy_fix", secondary: "retry_lan" },
  path_not_set: { tag: "No root / Read-only /usr", tone: "needs-you", title: () => "Add ~/.local/bin to PATH", primary: "copy_fix", secondary: "verify" },
  low_ram: { tag: "Low RAM", tone: "info", title: (name) => `Browser off on ${name}`, primary: "use_main", secondary: "keep_off" },
  asleep: { tag: "Laptop asleep / lid closed", tone: "needs-you", title: (name) => `${name} is asleep`, primary: "move_jobs", secondary: "copy_fix" },
  wsl_idle: { tag: "WSL paused", tone: "needs-you", title: () => "Windows paused WSL2", primary: "copy_fix", secondary: "retry_lan" },
  host_key_changed: { tag: "Host key changed", tone: "failed", title: (name) => `Host key for ${name} changed`, primary: "verify", secondary: null },
  device_policy: { tag: "Org policy", tone: "failed", title: () => "Remote access is off by policy", primary: "copy_fix", secondary: null },
  unsupported_arch: { tag: "Unsupported CPU", tone: "failed", title: (name) => `${name} can't run matrix-node`, primary: "copy_fix", secondary: null },
  missing_tools: { tag: "Missing tools", tone: "needs-you", title: () => "Install tar and gzip", primary: "copy_fix", secondary: "verify" },
  code_expired: { tag: "Code expired", tone: "neutral", title: () => "Pairing code expired", primary: "copy_fix", secondary: null },
  code_denied: { tag: "Denied", tone: "neutral", title: () => "Pairing was denied", primary: "copy_fix", secondary: null },
};

export const ISSUE_ACTION_LABEL: Record<IssueAction, string> = {
  copy_fix: "Copy fix", retry_lan: "Retry LAN", verify: "Verify", use_main: "Use Main", keep_off: "Keep off", move_jobs: "Move jobs", rescan: "Re-scan",
};

/** The issue tag gets the machine's RAM for low-RAM ("Low RAM (2 GB)"). */
export function issueTag(kind: ComputeIssueKind, node: ComputeNode): string {
  const tag = ISSUE_COPY[kind].tag;
  return kind === "low_ram" && node.capacity ? `${tag} (${Math.round(node.capacity.memory.totalBytes / GB)} GB)` : tag;
}

/** Diagnosable failures not shown as cards right now ("Also caught: …"). */
export const ALSO_CAUGHT = "Also caught: WSL pause, host-key, org policy.";
