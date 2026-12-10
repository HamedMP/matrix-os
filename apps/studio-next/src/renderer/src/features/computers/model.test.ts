import { describe, expect, it } from "vitest";
import { toStudioComputers } from "@/platform/computers";
import type { SessionRow } from "@/platform/feature";
import { ComputeApiError, createComputeApi, type ComputeNode, type Fetcher } from "./api";
import { capacityChips, computerCards, formatBytes, nodeFootnote, nodeName, nodeStatus, readinessRows, relativeTime, runningSummary, transportLabel } from "./model";

const NOW = Date.parse("2026-12-09T12:00:00Z");
const GB = 1e9;

const node = (patch: Partial<ComputeNode> = {}): ComputeNode => ({
  id: "n1", displayName: "old-thinkpad", os: "linux", osLabel: "Ubuntu 24.04", hardwareLabel: "Laptop", arch: "x86_64", footprint: "lightweight",
  transport: "tailscale", latencyMs: 22, profile: "standard", agentVersion: "0.4.0", updateAvailable: null, hasBrowser: false, keepAwakeOnAc: true,
  online: true, runningAgents: 0, reclaimableBytes: null, lastSeenAt: "2026-12-09T11:59:00Z",
  capacity: {
    memory: { totalBytes: 8 * GB, availableBytes: 6.16 * GB, swapUsedBytes: 0 }, pressure: { kind: "linux_psi", someAvg10: 0.4 }, pressureLevel: "ok",
    cpu: { cores: 4, load1m: 0.6 }, disk: { freeBytes: 142 * GB }, power: { onAc: true, batteryPct: null, lidInhibitActive: true }, maxConcurrentAgents: 3,
  },
  issues: [], revision: 1, ...patch,
});

describe("node names", () => {
  it("keeps a chosen name and replaces an install image's file name with the OS", () => {
    expect(nodeName({ displayName: "old-thinkpad", osLabel: "Ubuntu 24.04", os: "linux" })).toBe("old-thinkpad");
    expect(nodeName({ displayName: "Ubuntu-noble-latest-amd64-base.zst", osLabel: "Ubuntu 24.04", os: "linux" })).toBe("Ubuntu 24.04 node");
    expect(nodeName({ displayName: "base.img", osLabel: null, os: "linux" })).toBe("Linux node");
  });
});

describe("formatting", () => {
  it("formats bytes the way Figma writes them", () => {
    expect(formatBytes(6.2 * GB)).toBe("6.2 GB");
    expect(formatBytes(8 * GB)).toBe("8 GB");
    expect(formatBytes(1.1e12)).toBe("1.1 TB");
    expect(formatBytes(512e6)).toBe("512 MB");
  });
  it("reads last seen as minutes, hours or days ago", () => {
    expect(relativeTime("2026-12-09T11:58:00Z", NOW)).toBe("2 min ago");
    expect(relativeTime("2026-12-06T12:00:00Z", NOW)).toBe("3 days ago");
    expect(relativeTime("2026-12-09T11:59:59Z", NOW)).toBe("just now");
    expect(relativeTime(null, NOW)).toBe("never");
  });
});

describe("87.3 capacity row", () => {
  it("shows free memory, pressure, load and disk from the capacity sample", () => {
    expect(capacityChips(node().capacity)).toEqual(["6.2 / 8 GB free (77%)", "PSI 0.4%", "Load 0.6 / 4c", "142 GB free"]);
  });
  it("reads macOS pressure as a level", () => {
    const capacity = { ...node().capacity!, pressure: { kind: "macos_level", macosLevel: "normal" } };
    expect(capacityChips(capacity)[1]).toBe("Pressure: normal");
  });
  it("has no chips without a live sample", () => {
    expect(capacityChips(null)).toEqual([]);
  });
  it("leads the footnote with reclaimable memory, else settings and version", () => {
    expect(nodeFootnote(node())).toBe("Keep awake on AC · v0.4.0");
    expect(nodeFootnote(node({ keepAwakeOnAc: false, hasBrowser: true, updateAvailable: "0.4.1" }))).toBe("Browser on · Update v0.4.1");
    expect(nodeFootnote(node({ reclaimableBytes: 4.8 * GB }))).toBe("4.8 GB reclaimable in Needs you.");
  });
  it("names the transport with its latency when the platform measured one", () => {
    expect(transportLabel(node())).toBe("Tailscale · 22 ms");
    expect(transportLabel(node({ transport: "ssh", latencyMs: null }))).toBe("SSH");
  });
  it("pauses a critical machine, counts agents, caps a low-RAM machine, else online", () => {
    expect(nodeStatus(node())).toEqual({ label: "Online", tone: "done" });
    expect(nodeStatus(node({ runningAgents: 3 }))).toEqual({ label: "3 agents", tone: "done" });
    expect(nodeStatus(node({ capacity: { ...node().capacity!, pressureLevel: "critical" } }))).toEqual({ label: "Paused (RAM)", tone: "needs-you" });
    expect(nodeStatus(node({ profile: "low_ram", capacity: { ...node().capacity!, maxConcurrentAgents: 1 } }))).toEqual({ label: "Cap: 1 agent", tone: "info" });
    expect(nodeStatus(node({ online: false }))).toEqual({ label: "Offline", tone: "neutral" });
  });
});

describe("3f.2 computer cards", () => {
  const inventory = toStudioComputers([
    { runtimeSlot: "primary", label: "Main Computer", availability: "available", kind: "customer" },
    { runtimeSlot: "kiki", label: "kiki-staging", availability: "starting", kind: "ssh" },
  ]);
  const rows: SessionRow[] = [
    { id: "a", computer: "primary", icon: () => null, title: "fix", status: "working", open: () => undefined },
    { id: "b", computer: "primary", icon: () => null, title: "dev", status: "idle", open: () => undefined },
  ];

  it("puts platform computers first, then paired nodes, with the badge and action Figma gives each", () => {
    const cards = computerCards(inventory, [node(), node({ id: "n2", displayName: "pi", online: false, lastSeenAt: "2026-12-06T12:00:00Z" })], rows, NOW);
    expect(cards.map((card) => [card.name, card.badge, card.state, card.action])).toEqual([
      ["Main Computer", "Matrix", "connected", null],
      ["kiki-staging", "SSH", "reconnecting", "retry"],
      ["old-thinkpad", "Node", "connected", null],
      ["pi", "Node", "offline", "remove"],
    ]);
  });
  it("fills the columns from what is known and says Not reported for the rest", () => {
    const [main, , thinkpad, pi] = computerCards(inventory, [node(), node({ id: "n2", displayName: "pi", online: false, lastSeenAt: "2026-12-06T12:00:00Z" })], rows, NOW);
    expect(main?.columns).toEqual([{ label: "Where", value: "Matrix cloud" }, { label: "Version", value: "Not reported" }, { label: "Running", value: "2 sessions" }]);
    expect(thinkpad?.columns).toEqual([{ label: "Where", value: "Ubuntu 24.04 · x86_64" }, { label: "Host agent", value: "0.4.0" }, { label: "Running", value: "Nothing running" }]);
    expect(pi?.columns[2]).toEqual({ label: "Last seen", value: "3 days ago" });
  });
  it("summarises running work", () => {
    expect(runningSummary(0)).toBe("Nothing running");
    expect(runningSummary(1)).toBe("1 session");
  });
});

describe("87.2 readiness", () => {
  it("numbers the five checks and maps states to short pills", () => {
    const view = readinessRows({ nodeId: "n1", checks: [
      { id: "transport", label: "Transport", state: "ok", detail: "Tailscale direct · 22 ms" },
      { id: "identity", label: "Non-root identity", state: "ok", detail: null },
      { id: "engine", label: "Terminal engine", state: "running", detail: null },
      { id: "capacity", label: "Capacity stream", state: "pending", detail: null },
      { id: "power", label: "Power guard", state: "failed", detail: "On battery" },
    ] });
    expect(view.map((row) => [row.title, row.pill.label, row.detail])).toEqual([
      ["1. Transport", "Done", "Tailscale direct · 22 ms"],
      ["2. Non-root identity", "Done", "Checked"],
      ["3. Terminal engine", "Checking…", "Checking"],
      ["4. Capacity stream", "Waiting", "Waits for the first heartbeat"],
      ["5. Power guard", "Failed", "On battery"],
    ]);
  });
});

describe("api boundary", () => {
  const reply = (status: number, body: unknown): Fetcher => async () => ({ status, json: async () => body });
  it("maps platform statuses to typed errors without server text", async () => {
    await expect(createComputeApi(reply(404, { error: "not_found" })).lookup("K7M4-P9Q2")).rejects.toEqual(new ComputeApiError("not_found"));
    await expect(createComputeApi(reply(429, {})).installCommand({ os: "linux", footprint: "lightweight", transport: "tailscale", browserSidecar: false, keepAwake: true }))
      .rejects.toEqual(new ComputeApiError("limited"));
  });
  it("rejects a malformed code before calling the platform", async () => {
    let called = false;
    const api = createComputeApi(async () => { called = true; return { status: 200, json: async () => ({}) }; });
    await expect(api.lookup("k7m4p9q2")).rejects.toEqual(new ComputeApiError("invalid"));
    expect(called).toBe(false);
  });
  it("accepts the platform's nulls for facts it has not observed", async () => {
    const live = { ...node(), osLabel: null, hardwareLabel: null, profile: null, runningAgents: null };
    const [parsed] = await createComputeApi(reply(200, { items: [live] })).listNodes();
    expect(parsed?.osLabel).toBeNull();
  });
  it("treats an unexpected body as unavailable", async () => {
    await expect(createComputeApi(reply(200, { items: "nope" })).listNodes()).rejects.toEqual(new ComputeApiError("unavailable"));
  });
});
