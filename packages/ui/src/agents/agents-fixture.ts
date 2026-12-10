import type { ActivityInboxItem, AgentNode, InboxCounts, InboxTarget, SpawnHarness } from "@matrix-os/contracts/agents-orchestration";
import { isNeedsYou, PREVENTED_WAIT_SOURCE_REF, type Race, type WaitEdge } from "@matrix-os/contracts/agents-orchestration";
import { createAgentsClient, type AgentsSocket, type AgentsTransport } from "./agents-client.js";
import { createAgentsInboxStore, type AgentsInboxStore } from "./inbox-store.js";

/**
 * In-memory Agents gateway for the Studio gallery (Figma 3c.1 Running, 3c.3 Activity).
 * Every action the page can take (mark read, dismiss, snooze, stop, send, rename, pin, archive)
 * changes this fixture's state and streams the change back, so the gallery buttons work end to end.
 */

type FixtureComputer = { id: string; name: string };
export const FIXTURE_COMPUTERS: readonly FixtureComputer[] = [
  { id: "primary", name: "Main computer" },
  { id: "this-mac", name: "This computer" },
  { id: "build", name: "build-server" },
];

const MINUTE = 60_000;
let uuidCounter = 0;
function uuid(): string {
  uuidCounter += 1;
  return `00000000-0000-4000-8000-${String(uuidCounter).padStart(12, "0")}`;
}

interface NodeSeed { name: string; computer: string; harness: SpawnHarness | null; status: "blocked" | "working" | "error" | "done"; message: string; ageMin: number }
const NODES: NodeSeed[] = [
  { name: "ux-pass", computer: "primary", harness: "codex", status: "blocked", message: "Allow codex to edit 3 files?", ageMin: 0 },
  { name: "Flaky reconnect test", computer: "primary", harness: "claude", status: "blocked", message: "Run bun run test -- terminal/reconnect?", ageMin: 2 },
  { name: "fix-ci", computer: "primary", harness: "claude", status: "working", message: "Running tests again… 41s", ageMin: 2 },
  { name: "docs-sync", computer: "this-mac", harness: "opencode", status: "working", message: "Updating docs/dev/mobile-shell.md", ageMin: 2 },
  { name: "perf-trace", computer: "build", harness: "pi", status: "working", message: "Profiling terminal attach", ageMin: 2 },
  { name: "Inbox triage", computer: "primary", harness: null, status: "working", message: "Reading 14 new emails", ageMin: 2 },
  { name: "deploy-check", computer: "build", harness: "claude", status: "error", message: "ECONNREFUSED 10.0.0.12:5432", ageMin: 2 },
  { name: "review-3753", computer: "primary", harness: "codex", status: "done", message: "2 comments posted", ageMin: 2 },
  { name: "release-notes", computer: "this-mac", harness: "claude", status: "done", message: "release-notes/0.1.33.json", ageMin: 2 },
  { name: "Research: OSC status codes", computer: "primary", harness: "claude", status: "done", message: "Summary saved to notes", ageMin: 2 },
];

interface ItemSeed { title: string; computer: string; harness: string | null; source: string; kind: string; preview: string; ageMin: number; node?: string; read?: boolean }
const ITEMS: ItemSeed[] = [
  { title: "ux-pass", computer: "primary", harness: "codex", source: "terminal", kind: "question", preview: "Wants to edit 3 files in shell/src/components", ageMin: 0, node: "ux-pass" },
  { title: "Flaky reconnect test", computer: "primary", harness: null, source: "terminal", kind: "question", preview: "Run bun run test -- terminal/reconnect?", ageMin: 2, node: "Flaky reconnect test" },
  { title: "review-3753", computer: "primary", harness: "codex", source: "terminal", kind: "done", preview: "12 files reviewed, 2 comments", ageMin: 14, node: "review-3753", read: true },
  { title: "deploy-check", computer: "build", harness: "claude", source: "terminal", kind: "failed", preview: "exit 1 on build-server", ageMin: 21, node: "deploy-check", read: true },
  { title: "Inbox triage", computer: "primary", harness: null, source: "rabbit", kind: "info", preview: "3 emails need a reply from you", ageMin: 60, read: true },
  { title: "Daily standup", computer: "primary", harness: null, source: "rabbit", kind: "done", preview: "Posted to #tech", ageMin: 9 * 60, read: true },
];

/** The terminal text the Activity preview shows for a fixture item (Figma 3c.3 right pane). */
export const FIXTURE_TERMINAL: Record<string, { lines: string[]; prompt?: { question: string; files: string[]; options: string[] } }> = {
  "ux-pass": {
    lines: ["Updated row density tokens in shell/src/components/sidebar/Row.tsx", "Ran pnpm exec vitest run sidebar  ✓ 38 passed"],
    prompt: {
      question: "Allow codex to edit 3 files?",
      files: ["shell/src/components/sidebar/Row.tsx  +18 -9", "shell/src/components/sidebar/Section.tsx  +6 -2", "packages/ui/src/terminal-status-sidebar/model.ts  +4 -1"],
      options: ["Yes", "Yes, and don't ask again for these files", "No, tell codex what to do"],
    },
  },
};

function nodeFrom(seed: NodeSeed, now: number): AgentNode {
  const at = new Date(now - seed.ageMin * MINUTE).toISOString();
  const finished = seed.status === "done" || seed.status === "error";
  return {
    id: `fixture.${seed.name.replace(/[^A-Za-z0-9]+/g, "-").toLowerCase()}`,
    computerId: seed.computer, workspaceId: "matrix-os", tabId: seed.name.replace(/[^A-Za-z0-9]+/g, "-").toLowerCase(),
    parentNodeId: null, spaceId: null, name: seed.name, labels: {}, harness: seed.harness, template: null,
    placement: "tab", focus: false, lifetime: "outlive",
    state: finished ? "finished" : "live", createdBy: "user", depth: 0,
    exitCode: seed.status === "error" ? 1 : seed.status === "done" ? 0 : null,
    agentStatus: seed.status, statusMessage: seed.message, pinned: false, archived: false, revision: 1,
    createdAt: at, lastProgressAt: at,
  };
}

function itemFrom(seed: ItemSeed, nodes: readonly AgentNode[], seq: number, now: number): ActivityInboxItem {
  const node = nodes.find((entry) => entry.name === seed.node);
  const target: InboxTarget = node ? { kind: "terminal", workspaceId: node.workspaceId, tabId: node.tabId } : { kind: "none" };
  const at = new Date(now - seed.ageMin * MINUTE).toISOString();
  const needs = isNeedsYou(seed.kind);
  return {
    id: uuid(), source: seed.source, sourceRef: `fixture:${seed.title}`, kind: seed.kind, state: "open", revision: 1,
    title: seed.title, preview: seed.preview, harness: seed.harness, computerId: seed.computer, target,
    actions: needs ? [{ type: "open", label: "Open" }, { type: "snooze", label: "Snooze" }] : [{ type: "open", label: "Open" }, { type: "dismiss", label: "Dismiss" }],
    suggestedReplies: [], readAt: seed.read ? at : null, readDevice: seed.read ? "fixture" : null, snoozedUntil: null,
    createdAt: at, updatedAt: at, seq,
  };
}

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

class FixtureSocket implements AgentsSocket {
  readyState = 0;
  private listeners = new Map<string, Array<(event: { data?: unknown }) => void>>();
  constructor(private readonly onClose: (socket: FixtureSocket) => void) {}
  send(): void {}
  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onClose(this);
    this.emit("close");
  }
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  emit(type: string, event: { data?: unknown } = {}): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

export type FixtureScenario = "studio" | "watchdog";

/** Figma 5.3b: four agents on one task, one still working, one with failing tests. */
function fixtureRace(now: number): Race {
  const entry = (n: number, harness: "claude" | "codex" | "opencode" | "agy", model: string, state: "running" | "done", timeMs: number, costUsd: number, tokens: number, passed: number, files: number, add: number, del: number, testsExit: number | null) => ({
    id: `00000000-0000-4000-8000-0000000000f${n}`, harness, model, branch: `race/${harness === "agy" ? "antigravity" : harness}`, nodeId: null,
    workspaceId: "matrix-os", tabId: `race-${harness}`, state, failure: null, worktreeState: null,
    metrics: { timeMs, costUsd, tokens, testsPassed: passed, testsTotal: 18, testsRan: testsExit !== null, testsExitCode: testsExit, filesChanged: files, additions: add, deletions: del },
  });
  return {
    id: "00000000-0000-4000-8000-0000000000f0", projectId: "matrix-os", task: "Fix the flaky reconnect test", baseRef: "main", baseCommit: null, testCommand: "bun run test --filter reconnect",
    state: "running", winnerEntryId: null, mergedBranch: null, revision: 1, createdAt: new Date(now - 7 * MINUTE).toISOString(),
    entries: [
      entry(1, "claude", "Opus 5", "done", 372_000, 1.84, 412_000, 18, 3, 42, 11, 0),
      entry(2, "codex", "GPT-5.5", "running", 423_000, 1.21, 388_000, 17, 4, 61, 18, null),
      entry(3, "opencode", "GLM 5.3 Flash", "done", 280_000, 0.22, 290_000, 16, 2, 30, 4, 1),
      entry(4, "agy", "Gemini 3 Pro", "done", 321_000, 0.96, 350_000, 18, 2, 28, 9, 0),
    ],
  };
}

const CYCLE_ID = "0f3c2a9d8e7b6a5c4d3e2f1a0b9c8d7e";
const WATCHDOG_NODES: NodeSeed[] = [
  { name: "ws4-agents", computer: "primary", harness: "claude", status: "working", message: "Waiting for schema", ageMin: 8 },
  { name: "ws15-billing", computer: "primary", harness: "codex", status: "working", message: "Waiting for A6 layer", ageMin: 6 },
  { name: "Release soak", computer: "primary", harness: "claude", status: "working", message: "pnpm test", ageMin: 14 },
];

/** Figma 90.1–90.4: a two-agent deadlock, a refused wait and a stalled agent, as the watchdog reports them. */
function watchdogItems(nodes: readonly AgentNode[], now: number, next: () => number): ActivityInboxItem[] {
  const at = (ageMin: number) => new Date(now - ageMin * MINUTE).toISOString();
  const base = { state: "open" as const, revision: 1, harness: null, computerId: "primary", suggestedReplies: [], readAt: null, readDevice: null, snoozedUntil: null };
  const soak = nodes.find((node) => node.name === "Release soak")!;
  return [
    { ...base, id: uuid(), source: "watchdog", sourceRef: `deadlock:${CYCLE_ID}`, kind: "deadlock", title: "Agents are waiting on each other",
      preview: "ws4-agents → ws15-billing → ws4-agents", target: { kind: "none" }, actions: [{ type: "open", label: "Open" }, { type: "dismiss", label: "Dismiss" }],
      createdAt: at(2), updatedAt: at(2), seq: next() },
    { ...base, id: uuid(), source: "watchdog", sourceRef: PREVENTED_WAIT_SOURCE_REF, kind: "info", title: "Wait blocked · 409 wait_cycle",
      preview: "ws6-rabbits → ws4-agents rejected before the new wait began.", target: { kind: "none" }, actions: [{ type: "dismiss", label: "Dismiss" }],
      createdAt: at(1), updatedAt: at(1), seq: next() },
    { ...base, id: uuid(), source: "watchdog", sourceRef: `stall:${soak.id}`, kind: "stalled", title: "Release soak", harness: "claude",
      preview: "No progress for 10 min", target: { kind: "terminal", workspaceId: soak.workspaceId, tabId: soak.tabId },
      actions: [{ type: "nudge", label: "Nudge" }, { type: "interrupt", label: "Interrupt" }, { type: "open", label: "Open" }],
      createdAt: at(4), updatedAt: at(4), seq: next() },
    // Figma 85.11: a signed-out harness, a plan out of usage, and a guessed "maybe waiting" (WS-4's mission kinds).
    { ...base, id: uuid(), source: "coding_agent", sourceRef: "fixture:auth", kind: "agents.auth", title: "Codex is signed out on build-server", harness: "codex",
      preview: "Sign in once to resume Codex agents.", target: { kind: "terminal", workspaceId: soak.workspaceId, tabId: "ws15-billing" },
      actions: [{ type: "open", label: "Open" }], createdAt: at(3), updatedAt: at(3), seq: next() },
    { ...base, id: uuid(), source: "coding_agent", sourceRef: "fixture:usage", kind: "agents.out_of_usage", title: "Claude Max out until 14:10", harness: "claude",
      preview: "Paused · work saved · policy Ask.", target: { kind: "terminal", workspaceId: soak.workspaceId, tabId: "ws4-agents" },
      actions: [{ type: "open", label: "Open" }], createdAt: at(5), updatedAt: at(5), seq: next() },
    { ...base, id: uuid(), source: "watchdog", sourceRef: "fixture:maybe", kind: "agents.maybe_input", title: "Might be waiting for input", harness: "pi",
      preview: "Last line: \"Continue? (y/n)\"", target: { kind: "node", nodeId: soak.id },
      actions: [{ type: "open", label: "Open pane" }, { type: "not_blocked", label: "Not blocked" }], createdAt: at(1), updatedAt: at(1), seq: next() },
  ];
}

function fixtureTransport(computerId: string, now: () => number, scenario: FixtureScenario = "studio"): AgentsTransport {
  const watchdog = scenario === "watchdog";
  const nodes: AgentNode[] = (watchdog ? WATCHDOG_NODES : NODES).filter((seed) => seed.computer === computerId).map((seed) => nodeFrom(seed, now()));
  let seq = 0;
  const items: ActivityInboxItem[] = watchdog
    ? (computerId === "primary" ? watchdogItems(nodes, now(), () => ++seq) : [])
    : ITEMS.filter((seed) => seed.computer === computerId).map((seed) => itemFrom(seed, nodes, ++seq, now()));
  const party = (name: string) => ({ kind: "node" as const, id: nodes.find((node) => node.name === name)?.id ?? "fixture.unknown", name });
  let race: Race | null = !watchdog && computerId === "primary" ? fixtureRace(now()) : null;
  let edges: WaitEdge[] = watchdog && computerId === "primary" ? [
    { id: "00000000-0000-4000-8000-0000000000e1", waiter: party("ws4-agents"), target: party("ws15-billing"), reason: "wait", leaseExpiresAt: new Date(now() + 142_000).toISOString(), startedAt: new Date(now() - 8 * MINUTE).toISOString() },
    { id: "00000000-0000-4000-8000-0000000000e2", waiter: party("ws15-billing"), target: party("ws4-agents"), reason: "wait_children", leaseExpiresAt: new Date(now() + 118_000).toISOString(), startedAt: new Date(now() - 6 * MINUTE).toISOString() },
  ] : [];
  const sockets = new Set<FixtureSocket>();
  const broadcast = (type: string, subjectKind: string, subjectId: string, revision: number, payload: unknown) => {
    seq += 1;
    const frame = JSON.stringify({ type: "event", seq, event: { type, subjectKind, subjectId, revision, at: new Date(now()).toISOString(), payload } });
    for (const socket of sockets) queueMicrotask(() => socket.emit("message", { data: frame }));
    return seq;
  };
  const open = () => items.filter((item) => item.state === "open");
  const counts = (): InboxCounts => {
    const list = open();
    return {
      needsYou: list.filter((item) => isNeedsYou(item.kind)).length, open: list.length,
      byFilter: { all: list.length, agents: list.filter((i) => i.source !== "rabbit" && i.source !== "computer").length, rabbits: list.filter((i) => i.source === "rabbit").length, computers: list.filter((i) => i.source === "computer").length },
      seq,
    };
  };
  const touchItem = (item: ActivityInboxItem, change: Partial<ActivityInboxItem>) => {
    Object.assign(item, change, { revision: item.revision + 1, updatedAt: new Date(now()).toISOString() });
    item.seq = broadcast(item.state === "open" ? "inbox.item.upserted" : "inbox.item.resolved", "inbox_item", item.id, item.revision, { item: { ...item } });
    return item;
  };
  const touchNode = (node: AgentNode, change: Partial<AgentNode>, type = "node.status") => {
    Object.assign(node, change, { revision: node.revision + 1, lastProgressAt: new Date(now()).toISOString() });
    broadcast(type, "node", node.id, node.revision, { node: { ...node } });
    return node;
  };
  return {
    socketUrl: (path) => `fixture://${computerId}${path}`,
    createSocket: () => {
      const socket = new FixtureSocket((closed) => sockets.delete(closed));
      sockets.add(socket);
      queueMicrotask(() => {
        if (socket.readyState === 3) return;
        socket.readyState = 1;
        socket.emit("open");
        socket.emit("message", { data: JSON.stringify({ type: "ready", seq }) });
      });
      return socket;
    },
    async request(path, init) {
      try {
        return route(path, init);
      } catch (error: unknown) {
        console.warn("[agents-fixture] request failed:", path, error instanceof Error ? error.message : "unknown_error");
        return json({ error: "unavailable" }, 503);
      }
    },
  };
  function route(path: string, init: RequestInit): Response {
    {
      const url = new URL(path, "http://fixture.local");
      const method = init.method ?? "GET";
      const body = typeof init.body === "string" && init.body ? JSON.parse(init.body) as Record<string, unknown> : {};
      const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
      if (url.pathname === "/api/agents/inbox" && method === "GET") {
        const filter = url.searchParams.get("filter") ?? "all";
        const list = open().filter((item) => filter === "all" || (filter === "rabbits" ? item.source === "rabbit" : filter === "computers" ? item.source === "computer" : item.source !== "rabbit"));
        return json({ items: list.map((item) => ({ ...item })), nextCursor: null, counts: counts() });
      }
      if (url.pathname === "/api/agents/inbox/counts") return json(counts());
      if (url.pathname === "/api/agents/inbox/read" && method === "POST") {
        const upTo = typeof body.upToSeq === "number" ? body.upToSeq : null;
        const ids = Array.isArray(body.itemIds) ? body.itemIds as string[] : null;
        const readAt = new Date(now()).toISOString();
        const marked = open().filter((item) => !item.readAt && (ids ? ids.includes(item.id) : upTo === null || item.seq <= upTo));
        for (const item of marked) Object.assign(item, { readAt, readDevice: String(body.device ?? "web") });
        if (marked.length) broadcast("inbox.read", "owner", "fixture", 0, { itemIds: marked.map((item) => item.id), readAt, device: String(body.device ?? "web") });
        return json({ itemIds: marked.map((item) => item.id) });
      }
      if (parts[2] === "inbox" && parts[4] === "actions" && method === "POST") {
        const item = items.find((entry) => entry.id === parts[3]);
        if (!item) return json({ error: "not_found" }, 404);
        if (body.baseRevision !== item.revision) return json({ error: "stale_revision" }, 409);
        const type = String(body.type);
        if (type === "not_blocked" && item.kind === "agents.maybe_input") {
          return json({ item: touchItem(item, { state: "dismissed", snoozedUntil: new Date(now() + 30 * MINUTE).toISOString() }) });
        }
        if (type === "dismiss") return json({ item: touchItem(item, { state: "dismissed" }) });
        if (type === "snooze") return json({ item: touchItem(item, { state: "snoozed", snoozedUntil: new Date(now() + 24 * 60 * MINUTE).toISOString() }) });
        if (type === "reopen") return json({ item: touchItem(item, { state: "open", snoozedUntil: null }) });
        if (type === "resolve") return json({ item: touchItem(item, { state: "resolved" }) });
        return json({ item: { ...item } });
      }
      if (url.pathname === "/api/agents/nodes" && method === "GET") return json({ nodes: nodes.filter((node) => !node.archived).map((node) => ({ ...node })) });
      if (parts[2] === "nodes" && parts[4] === "send") return json({ ok: true });
      if ((parts[2] === "nodes" || parts[2] === "sessions") && parts[4] === "stop") {
        const node = nodes.find((entry) => entry.id === parts[3]);
        if (node) touchNode(node, { state: "finished", exitCode: 130, agentStatus: "done", statusMessage: "Stopped" }, "node.finished");
        return json({ ok: true });
      }
      if (parts[2] === "nodes" && parts[4] === "notes") return json(method === "GET" ? { notes: [], olderEvicted: 0 } : { note: { id: uuid(), text: body.text, author: "you", createdAt: new Date(now()).toISOString() } });
      if (parts[2] === "sessions" && parts[3] === "archived") return json({ nodes: nodes.filter((node) => node.archived).map((node) => ({ ...node })), nextBefore: null });
      if (parts[2] === "sessions" && parts[4] && method === "POST") {
        const node = nodes.find((entry) => entry.id === parts[3]);
        if (!node) return json({ error: "not_found" }, 404);
        const verb = parts[4];
        const change: Partial<AgentNode> = verb === "rename" ? { name: String(body.name) } : verb === "pin" ? { pinned: Boolean(body.pinned) }
          : verb === "archive" ? { archived: true } : verb === "restore" ? { archived: false } : {};
        return json({ node: touchNode(node, change) });
      }
      if (parts[2] === "wait-graph" && parts[3] === "cycles" && method === "GET") return json({ edges });
      if (url.pathname === "/api/agents/wait-graph" && method === "GET") return json({ edges });
      if (parts[2] === "wait-graph" && parts[3] === "edges" && method === "DELETE") {
        edges = edges.filter((edge) => edge.id !== parts[4]);
        // One released wait breaks the cycle: the watchdog resolves its warning.
        const cycle = items.find((item) => item.sourceRef === `deadlock:${CYCLE_ID}` && item.state === "open");
        if (cycle) touchItem(cycle, { state: "resolved" });
        return json({ ok: true });
      }
      if (parts[2] === "inbox" && parts[4] === "stall" && method === "GET") {
        return json({ lastProgressAt: new Date(now() - 14 * MINUTE).toISOString(), screenState: "unchanged", sampledAt: new Date(now() - MINUTE).toISOString(),
          snapshot: "$ pnpm test\nWaiting for the local test worker…", waits: 0 });
      }
      if (url.pathname === "/api/agents/spawn" && method === "POST") {
        const name = String(body.name ?? "agent").slice(0, 64);
        const slug = `${name.replace(/[^A-Za-z0-9]+/g, "-").toLowerCase()}-${nodes.length + 1}`;
        const at = new Date(now()).toISOString();
        const node: AgentNode = {
          ...nodeFrom({ name, computer: computerId, harness: (body.harness as SpawnHarness | undefined) ?? null, status: "working", message: "Starting…", ageMin: 0 }, now()),
          id: `fixture.${slug}`, tabId: slug, state: "starting", focus: body.background === false, createdAt: at, lastProgressAt: at,
        };
        nodes.push(node);
        broadcast("node.spawned", "node", node.id, node.revision, { node: { ...node } });
        setTimeout(() => { if (node.state === "starting") touchNode(node, { state: "live", statusMessage: "Reading the task" }); }, 1_500);
        return json({ node: { ...node }, replayed: false });
      }
      if (url.pathname === "/api/agents/broadcasts" && method === "POST") {
        const ids = Array.isArray(body.nodeIds) ? body.nodeIds as string[] : [];
        const recipients = ids.map((id) => {
          const node = nodes.find((entry) => entry.id === id);
          const live = node && (node.state === "live" || node.state === "starting");
          return { nodeId: id, name: node?.name ?? id, state: live ? "delivered" as const : "failed" as const, failure: !node ? "not_found" as const : live ? null : "not_live" as const };
        });
        const delivered = recipients.filter((entry) => entry.state === "delivered").length;
        return json({ broadcast: { id: uuid(), recipients, counts: { total: recipients.length, delivered, failed: recipients.length - delivered, uncertain: 0, pending: 0 }, createdAt: new Date(now()).toISOString() } });
      }
      if (url.pathname === "/api/agents/races" && method === "GET") return json({ races: race ? [race] : [] });
      if (parts[2] === "races" && race && parts[3] === race.id) {
        const current: Race = race;
        if (method === "GET" && !parts[4]) return json({ race: current });
        if (parts[4] === "pick") { race = { ...current, state: "picked", winnerEntryId: String(body.entryId), revision: current.revision + 1 }; return json({ race }); }
        if (parts[4] === "unpick") { race = { ...current, state: "running", winnerEntryId: null, revision: current.revision + 1 }; return json({ race }); }
        if (parts[4] === "cancel") { race = { ...current, state: "cancelled", revision: current.revision + 1 }; return json({ race }); }
        if (parts[4] === "benchmark") return json({ benchmark: { id: uuid(), raceId: current.id, projectId: current.projectId, task: current.task, baseCommit: null, testCommand: current.testCommand,
          entries: current.entries.map((entry) => ({ harness: entry.harness, ...(entry.model ? { model: entry.model.replace(/ /g, "-") } : {}) })), createdAt: new Date(now()).toISOString() } });
      }
      if (url.pathname === "/api/agents/races") return json({ error: "unavailable" }, 503);
      if (url.pathname === "/api/terminal/workspaces") return json({ workspaces: [] });
      return json({ error: "not_found" }, 404);
    }
  }
}

/** A started inbox store over the three fixture computers. Call `stop()` when the gallery unmounts. */
export function createAgentsFixtureStore(now: () => number = Date.now, scenario: FixtureScenario = "studio"): AgentsInboxStore {
  const store = createAgentsInboxStore({
    computers: FIXTURE_COMPUTERS.map((computer) => ({ computerId: computer.id, name: computer.name, client: createAgentsClient(fixtureTransport(computer.id, now, scenario)) })),
    now,
  });
  store.start();
  return store;
}
