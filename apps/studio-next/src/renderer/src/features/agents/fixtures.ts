/**
 * DESIGN FIXTURE (dev builds only): the Agents › Activity states drawn in Figma section 90
 * (90.1 deadlock 3442:238135, 90.3 stalled 3442:238533, 90.5 partial 3442:238902).
 * `?fixture=figma` shows the deadlock and stalled items; `?fixture=agents-partial` the
 * unreachable-computer state. Never shown with live data.
 */
import type { ActivityInboxItem, WaitEdge } from "@matrix-os/contracts/agents-orchestration";
import type { ComputerReach } from "./activity-model";

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const inSeconds = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();

const base: Pick<ActivityInboxItem, "state" | "revision" | "suggestedReplies" | "readAt" | "readDevice" | "snoozedUntil" | "seq"> = {
  state: "open", revision: 1, suggestedReplies: [], readAt: null, readDevice: null, snoozedUntil: null, seq: 1,
};

export const FIXTURE_ITEMS: ActivityInboxItem[] = [
  {
    ...base, id: "00000000-0000-4000-8000-000000000901", source: "watchdog", sourceRef: "cycle:ws4-agents:ws15-billing", kind: "deadlock",
    title: "ws4-agents and ws15-billing wait for each other", preview: "Cycle · 2 agents · detected 2m ago", harness: null, computerId: null,
    target: { kind: "node", nodeId: "ws4-agents" }, actions: [{ type: "open", label: "Show cycle" }],
    createdAt: minutesAgo(2), updatedAt: minutesAgo(2),
  },
  {
    ...base, id: "00000000-0000-4000-8000-000000000902", source: "wait", sourceRef: "wait:prevented", kind: "info",
    title: "Wait blocked · 409 wait_cycle", preview: "ws6-rabbits → ws4-agents rejected before lock.", harness: null, computerId: null,
    target: { kind: "none" }, actions: [], createdAt: minutesAgo(3), updatedAt: minutesAgo(3),
  },
  {
    ...base, id: "00000000-0000-4000-8000-000000000903", source: "watchdog", sourceRef: "stall:ws11-team", kind: "stalled",
    title: "No progress for 14 min", preview: "Idle since 13:58 · re-ping in 16m.", harness: "opencode", computerId: "kiki-staging",
    target: { kind: "terminal", workspaceId: "ws11", tabId: "ws11-team" },
    actions: [{ type: "nudge", label: "Nudge" }, { type: "interrupt", label: "Interrupt" }, { type: "open", label: "Open" }],
    createdAt: minutesAgo(14), updatedAt: minutesAgo(14),
  },
  {
    ...base, id: "00000000-0000-4000-8000-000000000904", source: "watchdog", sourceRef: "stale:ws11-team", kind: "info",
    title: "ws11-team", preview: "Watchdog threshold: 10 min without output.", harness: "opencode", computerId: "kiki-staging",
    target: { kind: "terminal", workspaceId: "ws11", tabId: "ws11-team" }, actions: [], createdAt: minutesAgo(14), updatedAt: minutesAgo(14),
  },
];

export const FIXTURE_EDGES: WaitEdge[] = [
  { id: "00000000-0000-4000-8000-000000000911", waiter: { kind: "node", id: "ws4-agents", name: "ws4-agents" }, target: { kind: "node", id: "ws15-billing", name: "ws15-billing" }, reason: "wait", leaseExpiresAt: inSeconds(142), startedAt: minutesAgo(8) },
  { id: "00000000-0000-4000-8000-000000000912", waiter: { kind: "node", id: "ws15-billing", name: "ws15-billing" }, target: { kind: "node", id: "ws4-agents", name: "ws4-agents" }, reason: "wait_children", leaseExpiresAt: inSeconds(118), startedAt: minutesAgo(6) },
];

/** What the edge waits for and where each agent runs (90.1 labels). */
export const FIXTURE_EDGE_NOTES: Record<string, { what: string; long: string }> = {
  "00000000-0000-4000-8000-000000000911": { what: "schema", long: "waits for schema" },
  "00000000-0000-4000-8000-000000000912": { what: "A6", long: "waits for A6 layer" },
};
export const FIXTURE_NODES: Record<string, string> = { "ws4-agents": "claude · Main computer", "ws15-billing": "codex · build-server" };
export const FIXTURE_SPACE = "Studio v2 launch";

/** 90.3 inspector extras: the watchdog's last sampled screen. */
export const FIXTURE_STALL = {
  path: "~/projects/ws11",
  lastProgress: "13:58",
  screen: "Unchanged",
  lines: [
    { kind: "cmd", text: "$ pnpm exec vitest run tests/org/invites.test.ts" },
    { kind: "muted", text: "RUN  v3.2.4 /home/matrix/ws11" },
    { kind: "warn", text: " ⠋ waiting for worker pool…" },
    { kind: "note", text: "— no screen change for 14m (watchdog: 10m) —" },
  ],
} as const;

export const FIXTURE_REACH: ComputerReach[] = [
  { slot: "primary", label: "Main computer", state: "ok", open: 0, ms: 120 },
  { slot: "this-mac", label: "This Mac", state: "ok", open: 0, ms: 84 },
  { slot: "kiki-staging", label: "kiki-staging", state: "ok", open: 0, ms: 210 },
  { slot: "build-server", label: "build-server", state: "unreachable", open: 0, ms: null },
];

export const FIXTURE_COUNTS = { running: 10, board: 17, rabbits: 4, computers: 3 };
