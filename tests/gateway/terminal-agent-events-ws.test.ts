import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono, type Context } from "hono";
import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { WebSocket } from "ws";
import { HERDR_TERMINAL_WORKSPACE_ID } from "@matrix-os/contracts/herdr-terminals";
import type { TeamTerminalOwnerEntry, TerminalWorkspace } from "@matrix-os/contracts";
import type { TerminalAgentFactsEntry } from "@matrix-os/terminal-runtime";
import type { UpgradeWebSocket } from "hono/ws";
import { createTerminalEventHub, type TerminalEventHub, type TerminalEventSubscriber } from "../../packages/gateway/src/terminal-agent/events.js";
import type { TerminalSeenStore } from "../../packages/gateway/src/terminal-agent/seen-store.js";
import { createTerminalAgentStatusSource } from "../../packages/gateway/src/terminal-agent/status-source.js";
import { registerTerminalEventWebSocket } from "../../packages/gateway/src/terminal-agent/events-ws.js";
import { buildTerminalEventsWsUrl } from "../../desktop/src/renderer/src/stores/terminal-agent-events.js";

const OWNER = "user_owner";
const matrixWorkspace = "tws_0123456789abcdef0123456789abcdef";
const matrixTab = "tt_0123456789abcdef0123456789abcdef";
const herdrTab = "tt_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

function workspace(id: string, tabId: string, status = "running") {
  return {
    id, scope: "main", canonicalSize: { cols: 80, rows: 24 }, status: "running", revision: 0,
    createdAt: "2026-11-11T10:00:00.000Z", updatedAt: "2026-11-11T10:00:00.000Z",
    tabs: [{
      id: tabId, workspaceId: id, name: "shell", cwd: "", status, revision: 0, order: 0, accessScope: "owner",
      incarnation: `ti_${"a".repeat(32)}`,
      createdAt: "2026-11-11T10:00:00.000Z", updatedAt: "2026-11-11T10:00:00.000Z",
    }],
  };
}

function memorySeen(): TerminalSeenStore & { marked: string[] } {
  const entries = new Map<string, { at: number; finished: boolean }>();
  const marked: string[] = [];
  return {
    marked,
    get: (key) => entries.get(key),
    mark: (key, at, finished) => { marked.push(key); entries.set(key, { at, finished }); },
    retain: () => undefined,
    size: () => entries.size,
    load: async () => undefined,
  };
}

async function gateway(options: {
  tabStatus?: string;
  seen?: TerminalSeenStore;
  team?: TeamTerminalOwnerEntry[];
  adopted?: () => TerminalWorkspace;
  agentFacts?: () => TerminalAgentFactsEntry[];
  nativeTopic?: (ref: { workspaceId: string; tabId: string; incarnation: string }) => Promise<string | null>;
  earlierNativeRows?: number;
  launchRepos?: () => Promise<ReadonlyMap<string, string>>;
  tabIncarnation?: () => string;
  agentStatus?: () => "idle" | "working" | undefined;
} = {}) {
  const project = workspace(matrixWorkspace, matrixTab, options.tabStatus);
  const topicRef = { workspaceId: matrixWorkspace, tabId: matrixTab, incarnation: project.tabs[0]!.incarnation };
  const { agentFacts } = options;
  const statusSource = agentFacts
    ? createTerminalAgentStatusSource({ runtime: { listAgentFacts: async () => agentFacts() }, ttlMs: 0 })
    : { get: async () => undefined, list: async () => {
      const status = options.agentStatus?.();
      return status ? new Map([[`${matrixWorkspace}:${matrixTab}`, { status }]]) : new Map();
    } };
  const hub = createTerminalEventHub({
    runtime: {
      listWorkspaces: async () => [
        options.nativeTopic ? { ...project, tabs: [
          ...Array.from({ length: options.earlierNativeRows ?? 0 }, (_, i) => ({
            ...project.tabs[0], id: `tt_${(100 + i).toString(16).padStart(32, "0")}`,
            nativeHost: { path: "/tmp/earlier-folder.sock", generation: "fixture" },
          })),
          { ...project.tabs[0], nativeHost: { path: "/tmp/fixture.sock", generation: "fixture" } },
        ] } : options.tabIncarnation ? { ...project, tabs: project.tabs.map((tab) => ({
          ...tab, incarnation: options.tabIncarnation!(),
        })) } : project,
        workspace(HERDR_TERMINAL_WORKSPACE_ID, herdrTab, options.tabStatus),
        ...(options.adopted ? [options.adopted()] : []),
      ] as never,
    },
    status: statusSource,
    nativeTopic: options.nativeTopic,
    launchRepos: options.launchRepos,
    nativeTopicCandidates: options.nativeTopic ? () => [topicRef] : undefined,
    ...(options.seen ? { seen: options.seen } : {}),
    autoStart: false,
  });
  cleanup.push(() => hub.shutdown());
  const app = new Hono();
  const ws = createNodeWebSocket({ app });
  const query = (c: Context, name: string) => new URL(c.req.url).searchParams.get(name) ?? undefined;
  registerTerminalEventWebSocket({
    app, upgradeWebSocket: ws.upgradeWebSocket, hub,
    getPrincipal: (c) => ({ userId: query(c, "user") ?? "", source: "test" as never }),
    getPreviewTerminalOwner: (c) => query(c, "previewOwner"),
    terminalOwnerIds: [OWNER],
    teamTerminals: options.team ? () => ({ onOwnerEntries(listener) { listener(options.team!); return () => undefined; } }) : undefined,
  });
  const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
  ws.injectWebSocket(server);
  if (!server.listening) await once(server, "listening");
  cleanup.push(() => new Promise<void>((resolve) => { server.close(() => resolve()); }));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no listener");
  async function connect(search: string, until: string) {
    const socket = new WebSocket(`ws://127.0.0.1:${address!.port}/ws/terminal/events?${search}`);
    cleanup.push(() => socket.terminate());
    const frames: Array<Record<string, unknown>> = [];
    socket.on("message", (data) => { frames.push(JSON.parse(String(data))); });
    const start = Date.now();
    while (!frames.some((frame) => frame.type === until)) {
      if (Date.now() - start > 2_000) throw new Error(`timed out; frames: ${JSON.stringify(frames)}`);
      await hub.tick();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return { socket, frames, frame: frames.find((frame) => frame.type === until)! };
  }
  return {
    connect,
    tick: hub.tick,
    async snapshot(search: string) {
      return (await connect(search, "snapshot")).frame as { tabs: Array<{ ref: { workspaceId: string } }> };
    },
  };
}

// Fault detected: a delegated preview collaborator discovers the owner's personal Herdr shells.
describe("WS /ws/terminal/events", () => {
  it("streams only negotiated owner launch origins for the same tab birth", async () => {
    const ref = { workspaceId: matrixWorkspace, tabId: matrixTab };
    const born = `ti_${"a".repeat(32)}`;
    let incarnation = born;
    const origin = "github.com/owner/project";
    const launchRepos = vi.fn(async () => new Map([[`${ref.workspaceId}:${ref.tabId}:${born}`, origin]]));
    const { connect, tick } = await gateway({ launchRepos, tabIncarnation: () => incarnation });
    const old = await connect(`user=${OWNER}&sidebar=herdr`, "snapshot");
    const preview = await connect(`user=collaborator&previewOwner=${OWNER}&sidebar=herdr&launch=repo-v1`, "snapshot");
    expect(launchRepos).not.toHaveBeenCalled();

    const owner = await connect(`user=${OWNER}&sidebar=herdr&launch=repo-v1`, "snapshot");
    await expect.poll(async () => { await tick(); return JSON.stringify(owner.frames); }).toContain(origin);
    const fresh = await connect(`user=${OWNER}&sidebar=herdr&launch=repo-v1`, "snapshot");
    expect(fresh.frame.tabs).toContainEqual(expect.objectContaining({
      ref, sidebar: expect.objectContaining({ incarnation: born, launchRepoKey: origin }),
    }));
    expect(JSON.stringify(old.frames)).not.toContain(origin);
    expect(JSON.stringify(preview.frames)).not.toContain(origin);

    incarnation = `ti_${"b".repeat(32)}`;
    await tick();
    const reused = await connect(`user=${OWNER}&sidebar=herdr&launch=repo-v1`, "snapshot");
    const currentTab = (reused.frame.tabs as Array<{ ref: typeof ref; sidebar?: object }>).find((tab) => tab.ref.tabId === ref.tabId);
    expect(currentTab?.sidebar).toMatchObject({ incarnation });
    expect(currentTab?.sidebar).not.toHaveProperty("launchRepoKey");
  });

  it("publishes base names and status before a deferred owner topic, keeping its saved tab name", async () => {
    const pending = Promise.withResolvers<string>();
    let status: "idle" | "working" = "idle";
    const topic = "ENG-535 messaging bridge";
    const nativeTopic = vi.fn(() => pending.promise);
    const { connect, tick } = await gateway({ nativeTopic, agentStatus: () => status });
    const ref = { workspaceId: matrixWorkspace, tabId: matrixTab };
    const incarnation = `ti_${"a".repeat(32)}`;
    const legacy = await connect(`user=${OWNER}`, "snapshot");
    const preview = await connect(`user=user_collaborator&previewOwner=${OWNER}&sidebar=herdr`, "snapshot");
    expect(nativeTopic).not.toHaveBeenCalled();
    const connecting = connect(`user=${OWNER}&sidebar=herdr`, "snapshot");
    try {
      const owner = await Promise.race([connecting, sleep(750, null)]);
      expect(owner).not.toBeNull();
      if (!owner) throw new Error("Missing base snapshot while topic is pending");
      expect(owner.frame.tabs).toContainEqual(expect.objectContaining({ ref, sidebar: {
        incarnation, workspaceTab: { workspaceId: matrixWorkspace, tabId: matrixTab, tabName: "shell" },
      } }));
      status = "working";
      await tick();
      await expect.poll(() => owner.frames).toContainEqual(expect.objectContaining({
        type: "event", event: expect.objectContaining({ kind: "status", ref, status }),
      }));
      pending.resolve(topic);
      const delta = expect.objectContaining({
        type: "event", event: expect.objectContaining({ kind: "sidebar", ref, facts: expect.objectContaining({ agentSessionTitle: topic }) }),
      });
      await expect.poll(async () => { await tick(); return owner.frames; }).toContainEqual(delta);
      expect(nativeTopic).toHaveBeenCalledWith({ ...ref, incarnation });
      for (const other of [legacy, preview]) {
        other.socket.send(JSON.stringify({ type: "ping" }));
        await expect.poll(() => other.frames.some((frame) => frame.type === "pong")).toBe(true);
        expect(JSON.stringify(other.frames)).not.toContain(topic);
      }
    } finally {
      pending.resolve(topic);
      await connecting;
    }
  });

  it("only sends the active action to opted-in owners and clears it when its pane proof changes", async () => {
    const ref = { workspaceId: matrixWorkspace, tabId: matrixTab };
    const incarnation = `ti_${"a".repeat(32)}`;
    let report: NonNullable<TerminalAgentFactsEntry["facts"]["report"]> = {
      state: "working", app: "codex", title: "Repair event replay", msg: "Running tests", atMs: 1,
    };
    let paneIncarnation = incarnation;
    const { connect, tick } = await gateway({
      agentFacts: () => [{
        ref,
        facts: { report, foreground: { name: "codex", agent: "codex" }, observedAtMs: 2 },
        sidebarBinding: { incarnation: paneIncarnation, paneId: "terminal_1" },
      }],
    });
    const owner = await connect(`user=${OWNER}&sidebar=herdr&rowAction=live`, "snapshot");
    const legacy = await connect(`user=${OWNER}&sidebar=herdr`, "snapshot");
    const preview = await connect(`user=user_collaborator&previewOwner=${OWNER}&sidebar=herdr&rowAction=live`, "snapshot");
    expect(owner.frame.tabs).toContainEqual(expect.objectContaining({
      ref, sidebar: expect.objectContaining({
        incarnation,
        agentSessionTitle: "Repair event replay",
        currentAction: { text: "Running tests", state: "working", source: "program-report" },
      }),
    }));
    expect(JSON.stringify(legacy.frame)).not.toContain('"currentAction"');
    expect(JSON.stringify(preview.frame)).not.toContain('"currentAction"');
    report = { state: "working", app: "codex", title: "Repair event replay", atMs: 2 };
    await tick();
    const latestSidebar = (frames: Array<Record<string, unknown>>) => frames
      .map((frame) => frame.event as { kind?: string; ref?: typeof ref; facts?: unknown } | undefined)
      .findLast((event) => event?.kind === "sidebar" && event.ref?.tabId === ref.tabId)?.facts;
    await expect.poll(() => latestSidebar(owner.frames)).toMatchObject({ agentSessionTitle: "Repair event replay" });
    expect(latestSidebar(owner.frames)).not.toHaveProperty("currentAction");
    report = { ...report, msg: "Running tests", atMs: 3 };
    paneIncarnation = `ti_${"b".repeat(32)}`;
    await tick();
    await expect.poll(() => latestSidebar(owner.frames)).toMatchObject({ incarnation });
    expect(latestSidebar(owner.frames)).not.toHaveProperty("currentAction");
    await expect.poll(() => latestSidebar(owner.frames)).not.toHaveProperty("agentSessionTitle");
    expect(latestSidebar(owner.frames)).not.toHaveProperty("currentAction");
    expect(JSON.stringify(legacy.frames)).not.toContain('"currentAction"');
    expect(JSON.stringify(preview.frames)).not.toContain('"currentAction"');
  });

  it("resolves its current proof after 32 earlier rows with no topic proof", async () => {
    const ref = { workspaceId: matrixWorkspace, tabId: matrixTab };
    const nativeTopic = vi.fn(async (requested: typeof ref) => requested.tabId === matrixTab ? "Verified topic" : null);
    const { connect, tick } = await gateway({ nativeTopic, earlierNativeRows: 32 });
    const owner = await connect(`user=${OWNER}&sidebar=herdr`, "snapshot");
    await expect.poll(async () => {
      await tick();
      return JSON.stringify(owner.frames);
    }).toContain("Verified topic");
    expect(nativeTopic.mock.calls.every(([requested]) => requested.tabId === matrixTab)).toBe(true);
  });

  it("streams verified adopted names, foreground and status through the current owner client URL only", async () => {
    const ref = { workspaceId: "tws_0123456789abcdef0123456789abcdea", tabId: "tt_0123456789abcdef0123456789abcdea" };
    const base = workspace(ref.workspaceId, ref.tabId);
    const incarnation = base.tabs[0]!.incarnation;
    let name = "Native tab";
    let report: NonNullable<TerminalAgentFactsEntry["facts"]["report"]> = { state: "working", app: "codex", atMs: 1 };
    const { connect, tick } = await gateway({
      adopted: () => ({
        ...base,
        scope: "herdr",
        herdrSession: "fixture",
        herdrSpace: { id: "sp_fixture", name: "Native space" },
        tabs: [{ ...base.tabs[0], name: "owner@shell:~", herdrTab: { id: "tb_fixture", name: "Saved tab" } }],
      }) as TerminalWorkspace,
      agentFacts: () => [{
        ref,
        facts: { report, foreground: { name: "codex", agent: "codex" }, observedAtMs: 2 },
        sidebarBinding: { incarnation, tab: { id: "tb_fixture", name } },
      }],
    });
    const params = new URL(buildTerminalEventsWsUrl("https://gateway.test", "primary")).searchParams;
    params.set("user", OWNER);
    const owner = await connect(params.toString(), "snapshot");
    const legacy = await connect(`user=${OWNER}`, "snapshot");
    params.set("user", "user_collaborator");
    params.set("previewOwner", OWNER);
    const preview = await connect(params.toString(), "snapshot");
    expect(owner.frame.tabs).toContainEqual(expect.objectContaining({
      ref,
      agentFacts: expect.objectContaining({ report }),
      sidebar: {
        incarnation, workspaceTab: {
          workspaceId: ref.workspaceId, workspaceName: "Native space", tabId: "tb_fixture", tabName: "Native tab",
        }, foreground: { name: "codex", agent: "codex" },
      },
    }));
    for (const other of [legacy, preview]) {
      expect(other.frame.tabs).not.toContainEqual(expect.objectContaining({ ref }));
    }

    name = "Native renamed tab";
    report = { state: "blocked", kind: "permission", app: "codex", atMs: 3 };
    await tick();
    const event = expect.objectContaining({ kind: "sidebar", ref, facts: expect.objectContaining({
      workspaceTab: expect.objectContaining({ tabName: "Native renamed tab" }),
    }) });
    await expect.poll(() => owner.frames).toContainEqual(expect.objectContaining({ type: "event", event }));
    await expect.poll(() => owner.frames).toContainEqual(expect.objectContaining({ type: "event", event: {
      kind: "agent", ref, facts: expect.objectContaining({ report }),
    } }));
    for (const other of [legacy, preview]) {
      other.socket.send(JSON.stringify({ type: "ping" }));
      await expect.poll(() => other.frames.some((frame) => frame.type === "pong")).toBe(true);
      expect(other.frames).not.toContainEqual(expect.objectContaining({ type: "event", event: expect.objectContaining({ ref }) }));
    }
  });

  it("allows the owner to opt in to sidebar facts while keeping previews and legacy clients on their v1 shape", async () => {
    const { snapshot } = await gateway();
    const owner = await snapshot(`user=${OWNER}&sidebar=herdr`);
    expect(owner.tabs[0]).toMatchObject({ sidebar: { incarnation: `ti_${"a".repeat(32)}` } });
    const preview = await snapshot(`user=user_collaborator&previewOwner=${OWNER}&sidebar=herdr`);
    const legacy = await snapshot(`user=${OWNER}`);
    expect(preview.tabs.every((tab) => !Object.hasOwn(tab, "sidebar"))).toBe(true);
    expect(legacy.tabs.every((tab) => !Object.hasOwn(tab, "sidebar"))).toBe(true);
  });

  it("streams Herdr terminals to the owner but not to a delegated preview collaborator", async () => {
    const { snapshot } = await gateway();
    const owner = await snapshot(`user=${OWNER}`);
    expect(owner.tabs.map((tab) => tab.ref.workspaceId)).toEqual([matrixWorkspace, HERDR_TERMINAL_WORKSPACE_ID]);
    const collaborator = await snapshot(`user=user_collaborator&previewOwner=${OWNER}`);
    expect(collaborator.tabs.map((tab) => tab.ref.workspaceId)).toEqual([matrixWorkspace]);
  });

  it("keeps shared terminal presence off a delegated preview subscriber", async () => {
    const ref = { workspaceId: matrixWorkspace, tabId: matrixTab };
    const scopeId = "10000000-0000-4000-8000-000000000101";
    const { connect } = await gateway({ team: [{ ref, scopeId, inputMode: "shared", marks: [],
      participants: [{ actorId: "user_editor", displayName: "Editor", role: "editor", connections: 1 }] }] });
    const owner = await connect(`user=${OWNER}`, "team");
    expect(owner.frame.tabs).toMatchObject({ [`${matrixWorkspace}:${matrixTab}`]: { scopeId } });
    const preview = await connect(`user=user_collaborator&previewOwner=${OWNER}`, "snapshot");
    preview.socket.send(JSON.stringify({ type: "ping" }));
    const start = Date.now();
    while (!preview.frames.some((frame) => frame.type === "pong")) {
      if (Date.now() - start > 2_000) throw new Error("terminal events did not answer ping");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(preview.frames.some((frame) => frame.type === "team")).toBe(false);
  });

  // Fault detected: attention (done/seen) names the owner's Herdr tabs to a
  // collaborator, or lets the collaborator mark them seen for the owner.
  it("keeps Herdr tabs out of a delegated collaborator's attention and seen marks", async () => {
    const seen = memorySeen();
    const { connect } = await gateway({ tabStatus: "exited", seen });
    const owner = await connect(`user=${OWNER}`, "attention");
    expect(Object.keys(owner.frame.tabs as object).some((key) => key.startsWith(HERDR_TERMINAL_WORKSPACE_ID))).toBe(true);
    const collaborator = await connect(`user=user_collaborator&previewOwner=${OWNER}`, "attention");
    const keys = Object.keys(collaborator.frame.tabs as object);
    expect(keys.length).toBe(1);
    expect(keys.some((key) => key.startsWith(HERDR_TERMINAL_WORKSPACE_ID))).toBe(false);

    collaborator.socket.send(JSON.stringify({ type: "seen", ref: { workspaceId: HERDR_TERMINAL_WORKSPACE_ID, tabId: herdrTab } }));
    collaborator.socket.send(JSON.stringify({ type: "seen", ref: { workspaceId: matrixWorkspace, tabId: matrixTab } }));
    const start = Date.now();
    while (seen.marked.length === 0) {
      if (Date.now() - start > 2_000) throw new Error("no seen mark arrived");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(seen.marked.every((key) => !key.startsWith(HERDR_TERMINAL_WORKSPACE_ID))).toBe(true);
  });
});

// Spec 2706 layer 4: the events socket accepts a bounded "seen" frame from the
// owner and still closes on anything else.

const seenRef = { workspaceId: "tws_0123456789abcdef0123456789abcdef", tabId: "tt_0123456789abcdef0123456789abcdef" };

type Handlers = {
  onOpen(event: unknown, ws: FakeSocket): void;
  onMessage(event: { data: unknown }, ws: FakeSocket): void;
  onClose(): void;
};
interface FakeSocket { sent: string[]; closed: Array<[number, string]>; send(data: string): void; close(code: number, reason: string): void; raw?: unknown }

function harness() {
  let factory: ((c: unknown) => Handlers) | null = null;
  const marks: unknown[] = [];
  const hub: TerminalEventHub = {
    subscribe: (_subscriber: TerminalEventSubscriber) => ({
      touch: () => undefined,
      close: () => undefined,
      markSeen: (marked) => { marks.push(marked); return true; },
    }),
    tick: async () => undefined,
    size: () => 1,
    shutdown: () => undefined,
  };
  registerTerminalEventWebSocket({
    app: { get: () => undefined } as unknown as Hono,
    upgradeWebSocket: ((created: (c: unknown) => Handlers) => { factory = created; return () => undefined; }) as unknown as UpgradeWebSocket,
    hub,
    getPrincipal: () => ({ userId: "owner" }) as never,
    terminalOwnerIds: ["owner"],
  });
  const ws: FakeSocket = {
    sent: [], closed: [],
    send(data) { this.sent.push(data); },
    close(code, reason) { this.closed.push([code, reason]); },
  };
  const handlers = factory!({ get: () => undefined });
  handlers.onOpen({}, ws);
  return { ws, handlers, marks };
}

describe("terminal events socket", () => {
  it("passes a seen mark to the hub without a reply", () => {
    const h = harness();
    h.handlers.onMessage({ data: JSON.stringify({ type: "seen", ref: seenRef }) }, h.ws);
    expect(h.marks).toEqual([seenRef]);
    expect(h.ws.sent).toEqual([]);
    expect(h.ws.closed).toEqual([]);
  });

  it("still answers pings", () => {
    const h = harness();
    h.handlers.onMessage({ data: JSON.stringify({ type: "ping" }) }, h.ws);
    expect(h.ws.sent).toEqual([JSON.stringify({ type: "pong" })]);
  });

  it.each([
    ["a malformed ref", { type: "seen", ref: { workspaceId: "../x", tabId: seenRef.tabId } }],
    ["extra fields", { type: "seen", ref: seenRef, at: "2026-11-11T10:00:00.000Z" }],
    ["an unknown type", { type: "mark-all-seen" }],
  ])("closes the socket on %s", (_label, frame) => {
    const h = harness();
    h.handlers.onMessage({ data: JSON.stringify(frame) }, h.ws);
    expect(h.marks).toEqual([]);
    expect(h.ws.closed[0]?.[0]).toBe(1003);
  });
});
