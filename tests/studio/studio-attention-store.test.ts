// @vitest-environment jsdom
// The shared attention source both hosts use (useStudioAttention / createStudioAttentionStore; attention-shelves spec).
// Faults detected: a get past the contract's 500-item cap (a 400 that blanks every shelf); writes not reflected until the
// next refetch; an undo that does not reach the server or hides a conflict; a failed refetch blanking known state (items
// hidden by stale state is fine, items un-hidden by an outage is not, but blanking also loses the archive count); a
// signed-out host calling the platform or showing shelf UI; a derived settle written on every render; settle-on-visit
// writing for items that are not done or are already settled; the maps growing without bound.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import {
  applyAttentionAction, attentionItemKey, type AttentionAction, type AttentionItemRef, type AttentionState,
} from "@matrix-os/contracts/studio";
import { createStudioAttentionStore, useStudioAttention, type AttentionSdkClient } from "../../packages/ui/src/studio/shell/studio-attention";
import type { StudioAttentionEntry } from "../../packages/ui/src/studio/model/attention-items";
import type { SidebarSources } from "../../packages/ui/src/studio/model/sidebar-model";
import { sidebarRowMenus } from "../../packages/ui/src/studio/registry/registries";

afterEach(cleanup);

const NOW = Date.parse("2026-12-10T12:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const tid = (n: number) => {
  const hex = n.toString(16).padStart(32, "0");
  return { workspaceId: `tws_${hex}`, tabId: `tt_${hex}` };
};
const terminalRef = (n: number): AttentionItemRef => ({ kind: "terminal", computerId: "computer:main", ...tid(n) });
const entry = (n: number, patch: Partial<StudioAttentionEntry> = {}): StudioAttentionEntry => {
  const ref = terminalRef(n);
  const { workspaceId, tabId } = tid(n);
  return { sidebarKey: `t:computer:main:${workspaceId}:${tabId}`, ref, key: attentionItemKey(ref), scopes: ["computer:computer:main"], status: "idle", activityAt: ago(10), ...patch };
};

function fakeServer() {
  const states = new Map<string, AttentionState>();
  const events = new Map<string, { key: string; before: AttentionState | null; revision: number }>();
  let failing = false;
  let n = 0;
  const fail = () => { if (failing) throw Object.assign(new Error("down"), { code: "unavailable" }); };
  const attention = {
    get: vi.fn(async (input: { items: AttentionItemRef[] }) => {
      fail();
      if (input.items.length > 500) throw Object.assign(new Error("too many"), { code: "invalid_request" });
      return { states: input.items.flatMap((item) => states.get(attentionItemKey(item)) ?? []) };
    }),
    set: vi.fn(async (input: { item: AttentionItemRef; action: AttentionAction; scopes?: string[] }) => {
      fail();
      const key = attentionItemKey(input.item);
      const before = states.get(key) ?? null;
      const result = applyAttentionAction(before, input.action, { item: input.item, now: new Date(NOW).toISOString(), ...(input.scopes ? { scopes: input.scopes } : {}) });
      if (!result.ok) throw Object.assign(new Error("invalid"), { code: "invalid_request" });
      if (!result.changed) return { state: result.state, eventId: null };
      states.set(key, result.state);
      const eventId = `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
      events.set(eventId, { key, before, revision: result.state.revision });
      return { state: result.state, eventId };
    }),
    undo: vi.fn(async (input: { eventId: string }) => {
      fail();
      const event = events.get(input.eventId);
      if (!event) throw Object.assign(new Error("nf"), { code: "not_found" });
      const current = states.get(event.key)!;
      if (current.revision !== event.revision) throw Object.assign(new Error("conflict"), { code: "conflict" });
      const restored: AttentionState = { ...(event.before ?? { ...current, snoozedAt: null, snoozedUntil: null, snooze: null, settledAt: null, settleReason: null, archivedAt: null }), revision: current.revision + 1 };
      states.set(event.key, restored);
      return { state: restored, eventId: `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}` };
    }),
    list: vi.fn(async () => { fail(); return { states: [...states.values()].filter((s) => s.archivedAt), nextCursor: null }; }),
    counts: vi.fn(async () => { fail(); return { archived: {}, archivedTotal: [...states.values()].filter((s) => s.archivedAt).length, snoozedTotal: 0 }; }),
  };
  const client: AttentionSdkClient = { studio: { attention } };
  return { client, attention, states, setFailing: (value: boolean) => { failing = value; } };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const target = () => {
  const listeners = new Set<() => void>();
  return { addEventListener: (_: string, fn: () => void) => listeners.add(fn), removeEventListener: (_: string, fn: () => void) => listeners.delete(fn), focus: () => listeners.forEach((fn) => fn()) };
};

describe("studio attention store", () => {
  it("reads stored state in batches of at most 500 and goes live", async () => {
    const server = fakeServer();
    const store = createStudioAttentionStore(() => server.client, { target: target() });
    store.sync(Array.from({ length: 1_200 }, (_, i) => entry(i)));
    await store.refresh();
    expect(server.attention.get).toHaveBeenCalledTimes(3);
    expect(server.attention.get.mock.calls.map(([input]) => input.items.length)).toEqual([500, 500, 200]);
    expect(store.getSnapshot().live).toBe(true);
  });

  it("set reflects the returned state at once, refreshes counts, and undo restores it", async () => {
    const server = fakeServer();
    const store = createStudioAttentionStore(() => server.client, { target: target() });
    store.sync([entry(1)]);
    await store.refresh();
    const result = await store.set(terminalRef(1), { type: "archive" });
    expect(result).toMatchObject({ ok: true, eventId: expect.any(String) });
    expect(server.attention.set).toHaveBeenCalledWith({ item: terminalRef(1), action: { type: "archive" }, scopes: ["computer:computer:main"] });
    expect(store.getSnapshot().states.get(attentionItemKey(terminalRef(1)))?.archivedAt).toBeTruthy();
    await flush();
    expect(store.getSnapshot().counts?.archivedTotal).toBe(1);
    const undone = await store.undo(result.ok ? result.eventId! : "");
    expect(undone.ok).toBe(true);
    expect(store.getSnapshot().states.get(attentionItemKey(terminalRef(1)))?.archivedAt).toBeNull();
  });

  it("undo after a newer change reports a conflict and refetches", async () => {
    const server = fakeServer();
    const store = createStudioAttentionStore(() => server.client, { target: target() });
    store.sync([entry(1)]);
    await store.refresh();
    const first = await store.set(terminalRef(1), { type: "archive" });
    await store.set(terminalRef(1), { type: "unarchive" });
    const calls = server.attention.get.mock.calls.length;
    expect(await store.undo(first.ok ? first.eventId! : "")).toEqual({ ok: false, reason: "conflict" });
    await flush();
    expect(server.attention.get.mock.calls.length).toBeGreaterThan(calls);
  });

  it("a failed refetch keeps the last good state and logs a coarse error", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const server = fakeServer();
    const store = createStudioAttentionStore(() => server.client, { target: target() });
    store.sync([entry(1)]);
    await store.refresh();
    await store.set(terminalRef(1), { type: "archive" });
    server.setFailing(true);
    await store.refresh();
    expect(store.getSnapshot().states.get(attentionItemKey(terminalRef(1)))?.archivedAt).toBeTruthy();
    expect(store.getSnapshot().live).toBe(true);
    expect(warn).toHaveBeenCalledWith("[studio] attention read failed", "unavailable");
    expect(await store.set(terminalRef(1), { type: "unarchive" })).toEqual({ ok: false, reason: "failed" });
    warn.mockRestore();
  });

  it("refetches on window focus", async () => {
    const server = fakeServer();
    const focus = target();
    const store = createStudioAttentionStore(() => server.client, { target: focus });
    store.sync([entry(1)]);
    const stop = store.start();
    await flush();
    const calls = server.attention.get.mock.calls.length;
    focus.focus();
    await flush();
    expect(server.attention.get.mock.calls.length).toBe(calls + 1);
    stop();
  });

  it("persists a derived settle once per item and activity, only while live", async () => {
    const server = fakeServer();
    const store = createStudioAttentionStore(() => server.client, { target: target() });
    store.sync([entry(1)]);
    store.settleDerived([{ item: terminalRef(1), reason: "idle", activityAt: ago(10_000) }]);
    expect(server.attention.set).not.toHaveBeenCalled();
    await store.refresh();
    store.settleDerived([{ item: terminalRef(1), reason: "idle", activityAt: ago(10_000) }]);
    store.settleDerived([{ item: terminalRef(1), reason: "idle", activityAt: ago(10_000) }]);
    await flush();
    expect(server.attention.set).toHaveBeenCalledTimes(1);
    expect(server.attention.set).toHaveBeenCalledWith({ item: terminalRef(1), action: { type: "settle", reason: "idle", activityAt: ago(10_000) }, scopes: ["computer:computer:main"] });
  });

  it("settles a done item on visit, and skips items that are not done or already settled since their activity", async () => {
    const server = fakeServer();
    const store = createStudioAttentionStore(() => server.client, { target: target() });
    const done = entry(1, { status: "done" });
    store.sync([done, entry(2, { status: "working" })]);
    await store.refresh();
    store.visit(entry(2, { status: "working" }));
    store.visit(done);
    await flush();
    expect(server.attention.set).toHaveBeenCalledTimes(1);
    expect(server.attention.set).toHaveBeenCalledWith({ item: terminalRef(1), action: { type: "settle", reason: "visit", activityAt: ago(10) }, scopes: ["computer:computer:main"] });
    store.visit(done);
    await flush();
    expect(server.attention.set).toHaveBeenCalledTimes(1);
  });

  it("caps the tracked items", async () => {
    const server = fakeServer();
    const store = createStudioAttentionStore(() => server.client, { target: target() });
    store.sync(Array.from({ length: 5_000 }, (_, i) => entry(i)));
    await store.refresh();
    const asked = server.attention.get.mock.calls.reduce((sum, [input]) => sum + input.items.length, 0);
    expect(asked).toBe(2_000);
  });
});

describe("useStudioAttention", () => {
  const ws = (c: string) => `tws_${c.repeat(32)}:tt_${c.repeat(32)}`;
  const SOURCES: SidebarSources = {
    computers: [{ id: "computer:main", label: "Main", kind: "matrix", connection: "connected", projects: [], terminals: [{ id: ws("a"), title: "alpha", status: "idle", updatedAt: ago(5) }] }],
    now: NOW,
  };

  it("is inert when signed out: no platform calls, the sources pass through, not live", async () => {
    const server = fakeServer();
    const getClient = vi.fn(() => server.client);
    const { result } = renderHook(() => useStudioAttention(null, getClient, SOURCES, { target: target() }));
    await act(flush);
    expect(result.current.live).toBe(false);
    expect(result.current.sources).toBe(SOURCES);
    expect(getClient).not.toHaveBeenCalled();
  });

  it("signed in: reads the items, then feeds archived state into the sources", async () => {
    const server = fakeServer();
    const ref: AttentionItemRef = { kind: "terminal", computerId: "computer:main", workspaceId: `tws_${"a".repeat(32)}`, tabId: `tt_${"a".repeat(32)}` };
    await server.client.studio.attention.set({ item: ref, action: { type: "archive" } });
    const { result } = renderHook(() => useStudioAttention("user_1", () => server.client, SOURCES, { target: target() }));
    await act(async () => { await flush(); await flush(); });
    expect(result.current.live).toBe(true);
    expect(result.current.sources.computers[0]!.terminals[0]!.lifecycle).toMatchObject({ item: ref, archivedAt: expect.any(String) });
    expect(result.current.counts?.archivedTotal).toBe(1);
  });

  it("settle-on-visit: opening a done row settles it once; a working row writes nothing", async () => {
    const server = fakeServer();
    const done: SidebarSources = { ...SOURCES, computers: [{ ...SOURCES.computers[0]!, terminals: [{ id: ws("a"), title: "alpha", status: "done", updatedAt: ago(5) }, { id: ws("b"), title: "bravo", status: "working", updatedAt: ago(5) }] }] };
    const { result } = renderHook(() => useStudioAttention("user_1", () => server.client, done, { target: target() }));
    await act(async () => { await flush(); await flush(); });
    const row = (c: string) => ({ type: "session" as const, key: `t:computer:main:${ws(c)}`, depth: 0, computerId: "computer:main", projectId: "__loose__", session: { id: ws(c), title: c, kind: "terminal" as const, status: "done" as const } });
    act(() => result.current.visitRow(row("b")));
    act(() => result.current.visitRow(row("a")));
    await act(flush);
    expect(server.attention.set).toHaveBeenCalledTimes(1);
    expect(server.attention.set.mock.calls[0]![0]).toMatchObject({ action: { type: "settle", reason: "visit", activityAt: ago(5) } });
    act(() => result.current.visitRow(row("a")));
    await act(flush);
    expect(server.attention.set).toHaveBeenCalledTimes(1);
  });

  it("This computer and SSH terminal rows offer Snooze and Archive, and Archive writes a native-terminal ref", async () => {
    const server = fakeServer();
    const native: SidebarSources = {
      computers: [
        { id: "local", label: "This Mac", kind: "local", connection: "connected", projects: [], terminals: [{ id: "t7", title: "scratch", status: "idle", updatedAt: ago(5) }] },
        { id: "ssh:vps", label: "vps", kind: "ssh", connection: "connected", projects: [], terminals: [{ id: "vps/t3", title: "deploy", status: "idle", updatedAt: ago(5) }] },
      ],
      now: NOW,
    };
    renderHook(() => useStudioAttention("user_1", () => server.client, native, { target: target() }));
    await act(async () => { await flush(); await flush(); });
    const snooze = sidebarRowMenus.get("attention.snooze")!;
    const archive = sidebarRowMenus.get("attention.archive")!;
    const local = { rowKind: "session" as const, id: "t7", computerId: "local" };
    const ssh = { rowKind: "session" as const, id: "vps/t3", computerId: "ssh:vps" };
    expect(snooze.when?.(local)).toBe(true);
    expect(snooze.when?.(ssh)).toBe(true);
    expect(archive.when?.(ssh)).toBe(true);
    await act(async () => { archive.run?.(ssh); await flush(); });
    expect(server.attention.set.mock.calls.at(-1)![0]).toMatchObject({ item: { kind: "native-terminal", computerId: "ssh:vps", address: "vps/t3" }, action: { type: "archive" } });
  });
});
