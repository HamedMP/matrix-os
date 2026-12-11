// Detects: Main-computer terminals showing the wrong agent state because the
// event stream carried only the 7501 word (spec 2772 agent-status S1).
import { describe, expect, it } from "vitest";
import { createTerminalEventHub, type TerminalEventFrame } from "../../packages/gateway/src/terminal-agent/events.js";
import { createTerminalAgentStatusSource } from "../../packages/gateway/src/terminal-agent/status-source.js";

const workspaceId = "tws_0123456789abcdef0123456789abcdef";
const tabId = "tt_0123456789abcdef0123456789abcdef";
const key = `${workspaceId}:${tabId}`;
const tab = {
  id: tabId, workspaceId, name: "review", cwd: "projects/app", status: "running", revision: 1, order: 0, accessScope: "owner",
  createdAt: "2026-11-11T10:00:00.000Z", updatedAt: "2026-11-11T10:00:00.000Z",
};
const working = { report: { state: "working", app: "claude-code", atMs: 5 }, foreground: { pid: 3, name: "claude", agent: "claude" }, observedAtMs: 100 };
const blocked = { ...working, report: { state: "blocked", kind: "permission", app: "claude-code", atMs: 9 }, observedAtMs: 200 };

function harness() {
  let entries: Array<{ ref: { workspaceId: string; tabId: string }; facts: unknown }> = [{ ref: { workspaceId, tabId }, facts: working }];
  let fail = false;
  let now = 0;
  const status = createTerminalAgentStatusSource({
    runtime: {
      listAgentStatuses: async () => [],
      listAgentFacts: async () => { if (fail) throw new Error("down"); return entries as never; },
    },
    now: () => now,
    ttlMs: 0,
  });
  const hub = createTerminalEventHub({
    runtime: {
      listWorkspaces: async () => [{
        id: workspaceId, scope: "home", canonicalSize: { cols: 80, rows: 24 }, status: "running", revision: 1,
        createdAt: "2026-11-11T10:00:00.000Z", updatedAt: "2026-11-11T10:00:00.000Z", tabs: [tab],
      }] as never,
    },
    status, now: () => now, autoStart: false,
  });
  const frames: TerminalEventFrame[] = [];
  hub.subscribe({ send: (frame) => { frames.push(frame); }, close: () => undefined });
  return {
    hub, frames,
    set: (facts: unknown) => { entries = [{ ref: { workspaceId, tabId }, facts }]; },
    fail: (value: boolean) => { fail = value; },
    advance: (ms: number) => { now += ms; },
  };
}

describe("observed terminal folder time", () => {
  it("keeps the first observed time until that exact tab changes folders", async () => {
    const ref = { workspaceId, tabId };
    const incarnation = `ti_${"1".repeat(32)}`;
    let cwd = "projects/first";
    let now = Date.parse("2026-12-10T12:00:00.000Z");
    const status = createTerminalAgentStatusSource({
      runtime: { listAgentFacts: async () => [{ ref, facts: working, folder: { cwd, incarnation } }] },
      now: () => now,
    });
    const read = async () => (await status.agentFacts()).folders?.get(`${workspaceId}:${tabId}`);
    const first = await read();
    expect(first).toEqual({ cwd, incarnation, updatedAt: new Date(now).toISOString() });
    now += 1_000;
    expect(await read()).toBe(first);
    cwd = "";
    now += 1_000;
    expect(await read()).toEqual({ cwd, incarnation, updatedAt: new Date(now).toISOString() });
  });
});

describe("terminal event hub children from the agent registry", () => {
  it("fills parentKey from the registry when herdr-core has no parent (agents/run children)", async () => {
    const childTab = "tt_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const hub = createTerminalEventHub({
      runtime: {
        listWorkspaces: async () => [{
          id: workspaceId, scope: "home", canonicalSize: { cols: 80, rows: 24 }, status: "running", revision: 1,
          createdAt: "2026-11-11T10:00:00.000Z", updatedAt: "2026-11-11T10:00:00.000Z",
          tabs: [tab, { ...tab, id: childTab, name: "child" }],
        }] as never,
      },
      status: createTerminalAgentStatusSource({
        runtime: {
          listAgentStatuses: async () => [],
          listAgentFacts: async () => [
            { ref: { workspaceId, tabId }, facts: working },
            { ref: { workspaceId, tabId: childTab }, facts: { ...working, parentKey: undefined } },
          ] as never,
        },
        ttlMs: 0,
      }),
      parents: async () => new Map([[`${workspaceId}:${childTab}`, key]]),
      autoStart: false,
    });
    const frames: TerminalEventFrame[] = [];
    hub.subscribe({ send: (frame) => { frames.push(frame); }, close: () => undefined });
    await hub.tick();
    const snapshot = frames[0] as Extract<TerminalEventFrame, { type: "snapshot" }>;
    expect(snapshot.tabs.find((entry) => entry.ref.tabId === childTab)?.agentFacts?.parentKey).toBe(key);
    expect(snapshot.tabs.find((entry) => entry.ref.tabId === tabId)?.agentFacts?.parentKey).toBeUndefined();
  });
});

describe("terminal event hub agent facts", () => {
  it("streams refreshed adopted names from the matched native group without using a legacy prompt title", async () => {
    const ref = { workspaceId, tabId };
    const incarnation = `ti_${"a".repeat(32)}`;
    let name: string | null = "Live tab";
    const status = createTerminalAgentStatusSource({ runtime: { listAgentFacts: async () => [{
      ref, facts: working, sidebarBinding: { incarnation, tab: { id: "native_tab", name }, space: { id: "native_space", name: "Live workspace" } },
    }] }, ttlMs: 0 });
    const hub = createTerminalEventHub({ runtime: { listWorkspaces: async () => [{
      id: workspaceId, scope: "herdr", herdrSession: "local", herdrSpace: { id: "native_space", name: "Old workspace" },
      canonicalSize: { cols: 80, rows: 24 }, status: "running", revision: 1,
      createdAt: tab.createdAt, updatedAt: tab.updatedAt, tabs: [{ ...tab, name: "owner@box:~", incarnation,
        herdrTab: { id: "native_tab", name: "Old tab" } }],
    }] as never }, status, autoStart: false });
    const frames: TerminalEventFrame[] = [];
    hub.subscribe({ includeSidebar: true, send: (frame) => frames.push(frame), close() {} });
    await hub.tick();
    expect(frames[0]).toMatchObject({ type: "snapshot", tabs: [{ sidebar: { workspaceTab: {
      workspaceId, workspaceName: "Live workspace", tabId: "native_tab", tabName: "Live tab",
    } } }] });

    name = null;
    await hub.tick();
    expect(frames.at(-1)).toMatchObject({ type: "event", event: { kind: "sidebar", ref, facts: { workspaceTab: {
      workspaceId, workspaceName: "Live workspace", tabId: "native_tab",
    } } } });
    expect(JSON.stringify(frames.at(-1))).not.toContain('"tabName"');
  });

  it("publishes tab names and incarnation-fenced foreground facts only on the opted-in owner stream", async () => {
    const ref = { workspaceId, tabId };
    const incarnation = `ti_${"1".repeat(32)}`;
    let shellIncarnation = incarnation;
    const report = { ...working.report, title: "Agent session" };
    const status = createTerminalAgentStatusSource({
      runtime: { listAgentFacts: async () => [{ ref, facts: { ...working, report }, sidebarBinding: { incarnation } }] }, ttlMs: 0,
    });
    const hub = createTerminalEventHub({ runtime: { listWorkspaces: async () => [{
      id: workspaceId, scope: "main", canonicalSize: { cols: 80, rows: 24 }, status: "running", revision: 1,
      createdAt: tab.createdAt, updatedAt: tab.updatedAt, tabs: [{ ...tab, incarnation: shellIncarnation }],
    }] as never }, status, autoStart: false });
    const sidebar: TerminalEventFrame[] = [];
    const legacy: TerminalEventFrame[] = [];
    hub.subscribe({ includeSidebar: true, send: (frame) => sidebar.push(frame), close() {} });
    hub.subscribe({ send: (frame) => legacy.push(frame), close() {} });
    await hub.tick();
    expect(sidebar[0]).toMatchObject({ type: "snapshot", tabs: [{ ref, sidebar: {
      incarnation, workspaceTab: { workspaceId, tabId, tabName: "review" }, agentSessionTitle: "Agent session",
      foreground: { name: "claude", agent: "claude" },
    } }] });
    expect(legacy[0]).toMatchObject({ type: "snapshot", tabs: [{ ref, name: "review" }] });
    expect(JSON.stringify(legacy)).not.toContain('"sidebar"');

    shellIncarnation = `ti_${"2".repeat(32)}`;
    await hub.tick();
    const event = sidebar.find((frame) => frame.type === "event" && frame.event.kind === "sidebar");
    expect(event).toMatchObject({ type: "event", event: { kind: "sidebar", ref, facts: {
      incarnation: shellIncarnation, workspaceTab: { workspaceId, tabId, tabName: "review" },
    } } });
    expect(JSON.stringify(event)).not.toContain("Agent session");
    expect(JSON.stringify(event)).not.toContain("foreground");
    expect(JSON.stringify(legacy)).not.toContain('"sidebar"');
  });

  it("snapshots carry facts, fresh facts carry no observed time, changes send one agent event", async () => {
    const h = harness();
    await h.hub.tick();
    const snapshot = h.frames[0];
    expect(snapshot).toMatchObject({ type: "snapshot", tabs: [{ ref: { workspaceId, tabId }, agentFacts: { ...working, observedAtMs: null } }] });

    await h.hub.tick();
    expect(h.frames).toHaveLength(1);

    h.set(blocked);
    await h.hub.tick();
    expect(h.frames.at(-1)).toMatchObject({ type: "event", event: { kind: "agent", ref: { workspaceId, tabId }, facts: { ...blocked, observedAtMs: null } } });
  });

  it("keeps the last facts with their real observed time when the runtime cannot answer", async () => {
    const h = harness();
    await h.hub.tick();
    h.fail(true);
    h.advance(1_000);
    await h.hub.tick();
    expect(h.frames.at(-1)).toMatchObject({ type: "event", event: { kind: "agent", facts: { observedAtMs: 100 } } });
    expect(JSON.stringify(h.frames)).not.toContain(key + "x");
  });
});
