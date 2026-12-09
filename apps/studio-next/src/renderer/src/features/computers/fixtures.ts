import { fixtureActive } from "@/platform/launch";
import type { ComputeIssue, ComputeNode, InstallCommand, PendingEnrollment, Readiness } from "./api";
import type { ComputerCard } from "./model";

/**
 * DESIGN FIXTURE (dev builds only, `?fixture=figma` / `?fixture=figma-nodes`): the sample data drawn
 * in Figma 3f.2, 3b.17, 87.1-87.4 and 3a.2-3a.5. Never shown with live data; used for pixel comparison.
 */
const GB = 1e9;
const capacity = (total: number, free: number, psi: number | "normal", load: number, cores: number, disk: number, level: "ok" | "pressured" | "critical" = "ok", max = 3): ComputeNode["capacity"] => ({
  memory: { totalBytes: total * GB, availableBytes: free * GB, swapUsedBytes: 0 },
  pressure: psi === "normal" ? { kind: "macos_level", macosLevel: "normal" } : { kind: "linux_psi", someAvg10: psi },
  pressureLevel: level,
  cpu: { cores, load1m: load },
  disk: { freeBytes: disk * GB },
  power: { onAc: true, batteryPct: null, lidInhibitActive: true },
  maxConcurrentAgents: max,
});
const base: Pick<ComputeNode, "footprint" | "hasBrowser" | "keepAwakeOnAc" | "online" | "runningAgents" | "reclaimableBytes" | "lastSeenAt" | "issues" | "revision" | "updateAvailable" | "profile"> = {
  footprint: "lightweight", hasBrowser: false, keepAwakeOnAc: false, online: true, runningAgents: 0, reclaimableBytes: null, lastSeenAt: "2026-12-09T11:59:00Z", issues: [], revision: 1, updateAvailable: null, profile: "standard",
};

/** 87.3 "Computers (5)". */
export const FIXTURE_NODES: ComputeNode[] = [
  { ...base, id: "fx-thinkpad", displayName: "old-thinkpad", os: "linux", osLabel: "Ubuntu 24.04", hardwareLabel: "Laptop", arch: "x86_64", transport: "tailscale", latencyMs: 22, agentVersion: "0.4.0", keepAwakeOnAc: true, capacity: capacity(8, 6.16, 0.4, 0.6, 4, 142) },
  { ...base, id: "fx-mac-mini", displayName: "mac-mini-studio", os: "macos", osLabel: "macOS 15.2", hardwareLabel: "M2 Pro", arch: "arm64", transport: "desktop_link", latencyMs: 4, agentVersion: "0.4.0", updateAvailable: "0.4.1", hasBrowser: true, runningAgents: 3, capacity: capacity(32, 19.4, "normal", 2.1, 10, 410) },
  { ...base, id: "fx-build", displayName: "build-server", os: "linux", osLabel: "Debian 12", hardwareLabel: "Server", arch: "x86_64", transport: "ssh", latencyMs: 18, agentVersion: "0.4.0", reclaimableBytes: 4.8 * GB, capacity: capacity(64, 5.1, 14, 11.2, 16, 1100, "critical") },
  { ...base, id: "fx-pi5", displayName: "pi5-homelab", os: "raspberry_pi", osLabel: "Raspberry Pi", hardwareLabel: "arm64", arch: "arm64", transport: "tailscale", latencyMs: 31, agentVersion: "0.4.0", profile: "low_ram", capacity: capacity(2, 1.4, 0.1, 0.2, 4, 48, "ok", 1) },
];

/** 3f.2 columns and actions as Figma draws them for the five sample computers (by runtime slot). */
export const FIXTURE_CARD_COLUMNS: Record<string, { columns: Array<{ label: string; value: string }>; action: "update" | "terminal" | "retry" | "remove" | null }> = {
  primary: { columns: [{ label: "Where", value: "eu-central · cpx32" }, { label: "Version", value: "v2026.12.07-2291" }, { label: "Running", value: "3 agents · 7 terminals" }], action: "update" },
  "this-mac": { columns: [{ label: "Where", value: "macOS 26 · arm64" }, { label: "Version", value: "Desktop 0.1.33" }, { label: "Running", value: "1 terminal" }], action: null },
  "build-server": { columns: [{ label: "Address", value: "matrix@build-server.local" }, { label: "Host agent", value: "0.1.33" }, { label: "Running", value: "2 terminals · 1 agent" }], action: "terminal" },
  "kiki-staging": { columns: [{ label: "Address", value: "deploy@10.0.4.20" }, { label: "Host agent", value: "0.1.31 · update ready" }, { label: "Last seen", value: "2 min ago" }], action: "retry" },
  "old-laptop": { columns: [{ label: "Address", value: "hamed@old-laptop.lan" }, { label: "Host agent", value: "0.1.20" }, { label: "Last seen", value: "3 days ago" }], action: "remove" },
};

/** Hosts in ~/.ssh/config not added yet (3f.2, 3a.2). */
export const FIXTURE_SSH_HOSTS: Array<{ name: string; address: string }> = [
  { name: "staging-db", address: "admin@staging-db.internal" },
  { name: "pi-cluster", address: "pi@192.168.1.40 · ProxyJump bastion" },
  { name: "build-server", address: "matrix@build-server.local" },
];

/** 3b.17 "build-server" in its own tab. */
export const FIXTURE_COMPUTER_TAB = {
  address: "matrix@build-server.local · Ubuntu 24.04 · host agent 0.1.33",
  stats: [{ label: "Running", value: "2 terminals · 1 agent" }, { label: "CPU / memory", value: "38% · 6.1 of 16 GB" }, { label: "Ports", value: "8787 · 5432" }, { label: "Disk", value: "41 GB free" }],
  sessions: [
    { title: "deploy-check · claude", status: "failed" as const, meta: "matrix-os-site · exit 1", line: "✗ ECONNREFUSED 10.0.0.12:5432" },
    { title: "api-soak · shell", status: "idle" as const, meta: "kiki · idle 1h", line: "$ wrangler dev --port 8787" },
    { title: "tests · worker of coordinator", status: "working" as const, meta: "dispatched from Main computer", line: "› vitest run terminal (3/5)" },
  ],
};

export const FIXTURE_INSTALL: InstallCommand = {
  command: "curl -fsSL https://get.matrix-os.com | sh -s -- --join --pair K7M4-P9Q2",
  sha256: "0".repeat(64),
  userCode: "K7M4-P9Q2",
  expiresAt: "2026-12-09T13:42:00Z",
};

/** 87.2 "Pairing old-thinkpad…". */
export const FIXTURE_ENROLLMENT: PendingEnrollment = {
  userCode: "K7M4-P9Q2", hostname: "old-thinkpad", os: "linux", osLabel: "Ubuntu 24.04", arch: "x86_64", cpuCores: 4, ramBytes: 8 * GB, diskFreeBytes: 142 * GB, uid: 1000,
  transport: "tailscale", reachAddress: "100.88.14.9", fingerprint: "SHA256:9f8a…4c21 (Ed25519)", handshakeVerified: true, ipPrefix: "100.88.14.0/24", status: "pending", expiresAt: "2026-12-09T13:42:00Z",
};

export const FIXTURE_READINESS: Readiness = {
  nodeId: "fx-thinkpad",
  checks: [
    { id: "transport", label: "Transport", state: "ok", detail: "Tailscale direct · 22 ms" },
    { id: "identity", label: "Non-root identity", state: "ok", detail: "hamed (uid 1000) · ~/.local/bin" },
    { id: "engine", label: "Terminal engine", state: "ok", detail: "herdr-core 0.1.23 · linger on" },
    { id: "capacity", label: "Capacity stream", state: "ok", detail: "6.2 GB free · PSI 0.4% · 15 s" },
    { id: "power", label: "Power guard", state: "running", detail: "Keep awake on AC ready" },
  ],
};

/** 87.4 "Fix connection issues": four issues on three machines. */
export const FIXTURE_ISSUES: Array<{ node: string; tag: string; tagTone: "failed" | "needs-you" | "info"; title: string; issue: ComputeIssue; actions: [string, string] }> = [
  { node: "old-thinkpad", tag: "Behind NAT", tagTone: "failed", title: "Can't reach old-thinkpad", issue: { kind: "nat_unreachable", message: "Router blocks SSH and Tailscale is off.", fixCommand: "matrix node tailscale on" }, actions: ["Copy fix", "Retry LAN"] },
  { node: "old-thinkpad", tag: "No root / Read-only /usr", tagTone: "needs-you", title: "Add ~/.local/bin to PATH", issue: { kind: "path_not_set", message: "Installed without sudo; PATH not updated yet.", fixCommand: "echo 'export PATH=\"$HOME/.local/bin:$PATH\"' >> ~/.bashrc" }, actions: ["Copy fix", "Verify"] },
  { node: "pi5-homelab", tag: "Low RAM (2 GB)", tagTone: "info", title: "Browser off on pi5-homelab", issue: { kind: "low_ram", message: "2 GB RAM limits node to 1 terminal agent.", fixCommand: null }, actions: ["Use Main", "Keep off"] },
  { node: "old-thinkpad", tag: "Laptop asleep / lid closed", tagTone: "needs-you", title: "old-thinkpad is asleep", issue: { kind: "asleep", message: "Lid closed 14 m ago. 2 queued jobs held.", fixCommand: "matrix node power --keep-awake-ac on" }, actions: ["Move jobs", "Copy fix"] },
];

/** Applies the 3f.2 sample columns under `?fixture=figma`; live cards pass through unchanged. */
export function withCardFixture(cards: ComputerCard[]): ComputerCard[] {
  if (!fixtureActive("figma")) return cards;
  return cards.map((card) => {
    const fixture = card.slot ? FIXTURE_CARD_COLUMNS[card.slot] : undefined;
    return fixture ? { ...card, columns: fixture.columns, action: fixture.action } : card;
  });
}
