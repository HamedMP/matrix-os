// @vitest-environment jsdom
import React, { useEffect, useState } from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AttentionItemRefSchema, attentionItemKey, type AttentionItemRef, type StudioTabRef } from "@matrix-os/contracts/studio";
import * as studio from "@matrix-os/ui/studio";
import { createTestPlatformDb, destroyTestPlatformDb } from "../platform/platform-db-test-helper";
import { createStudioSpacesFixtureApp, STUDIO_SPACES_FIXTURE_ORIGIN, studioSpacesFixtureToken } from "../platform/studio-spaces-fixture";
import { JWT_SECRET } from "../platform/proxy-routing-test-utils";

const owner = "user_mixed_attention_surface";
const computerId = "computer:primary";
const terminal = AttentionItemRefSchema.parse({ kind: "terminal", computerId, workspaceId: `tws_${"1".repeat(32)}`,
  tabId: `tt_${"2".repeat(32)}`, incarnation: `ti_${"3".repeat(32)}` });
const archived: AttentionItemRef[] = [terminal, { kind: "chat", computerId, chatId: "archived-first" },
  { kind: "agent", computerId, nodeId: "archived-agent" }, { kind: "chat", computerId, chatId: "archived-second" }];

beforeEach(() => {
  vi.stubEnv("PLATFORM_JWT_SECRET", JWT_SECRET);
  vi.stubGlobal("Uint8Array", new TextEncoder().encode("").constructor);
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it("opens the exact mixed Archive from the real owner count without resurrecting native address-only entries", async () => {
  const { db } = await createTestPlatformDb({ serializeTransactions: true });
  const lifetime = new AbortController();
  const calls: { method: string; input: unknown }[] = [];
  try {
    const app = createStudioSpacesFixtureApp(db);
    const token = await studioSpacesFixtureToken(owner);
    async function operation(method: string, input: unknown, signal = lifetime.signal) {
      calls.push({ method, input });
      const response = await app.request(`${STUDIO_SPACES_FIXTURE_ORIGIN}/api/v1/studio.attention.${method}`, {
        method: "POST", body: JSON.stringify(input), signal,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", host: "app.matrix-os.com" },
      });
      const reply = await response.json();
      expect(response.status).toBe(200);
      expect(reply.ok).toBe(true);
      return reply.result;
    }
    for (const item of archived) await operation("set", { item, action: { type: "archive" } });
    const legacy = AttentionItemRefSchema.parse({ kind: "native-terminal", computerId: "local", address: "t9" });
    const now = new Date();
    await db.executor.insertInto("studio_attention_items").values({ owner, item_key: attentionItemKey(legacy), item: JSON.stringify(legacy),
      archived_at: now, updated_at: now, revision: 1, scopes: [], snoozed_at: null, snoozed_until: null, snooze_until_reply: false,
      settled_at: null, settle_reason: null }).execute();
    const source: studio.StudioAttentionSource = {
      ownerKey: "fixture/owner/1", signal: lifetime.signal,
      port: {
        counts: (input, { signal }) => operation("counts", input, signal),
        list: (input, { signal }) => operation("list", input, signal),
        set: (input, { signal }) => operation("set", input, signal),
      },
    };
    expect(await operation("counts", {})).toMatchObject({ archivedTotal: 4 });
    calls.length = 0;
    studio.registerStudioInboxSurface?.();
    const opened = vi.fn<(ref: StudioTabRef) => void>();
    let mountedAttention: studio.StudioAttention | null = null;
    const computer = { id: computerId, kind: "matrix", label: "Main", connection: "connected", projects: [] } as const;
    function Host() {
      const [ref, setRef] = useState<StudioTabRef | null>(null);
      const attention = studio.useStudioAttention?.(source);
      useEffect(() => { mountedAttention = attention ?? null; }, [attention]);
      useEffect(() => studio.studioHost.bind({ openTab(value) { opened(value); setRef(value); }, openSettings: vi.fn() }), []);
      const Surface = ref ? studio.resolveTabSurface(ref)?.component : undefined;
      const sidebar = <studio.StudioSidebar computers={[computer]} rows={[]} selection="all" onSelect={vi.fn()} signedIn
        search="" onSearch={vi.fn()} split={0.45} onOpen={vi.fn()} onToggle={vi.fn()} attention={attention} />;
      return attention && studio.StudioInboxContext ? <studio.StudioInboxContext.Provider value={{ attention }}>
        {sidebar}
        {Surface && ref ? <Surface tabId="fixture-inbox" tabRef={ref} active /> : null}
      </studio.StudioInboxContext.Provider> : sidebar;
    }
    render(<Host />);
    const archive = await screen.findByRole("treeitem", { name: "Archive, 4" });
    expect(calls).toContainEqual({ method: "counts", input: {} });
    fireEvent.click(archive);
    expect(opened).toHaveBeenCalledExactlyOnceWith({ kind: "builtin", computerId: "local", path: "__inbox__" });
    expect(await screen.findByRole("tab", { name: "Archive", selected: true })).toBeVisible();
    const list = within(await screen.findByRole("list", { name: "Archive" }));
    expect(list.getAllByRole("listitem")).toHaveLength(4);
    expect(list.getAllByText("Archived chat")).toHaveLength(2);
    expect(list.getByText("Archived terminal")).toBeVisible();
    expect(list.getByText("Archived agent")).toBeVisible();
    expect(list.queryByText(/t9/)).toBeNull();
    expect(calls).toContainEqual({ method: "list", input: { shelf: "archived", limit: 50 } });

    const item = AttentionItemRefSchema.parse({ ...terminal, tabId: `tt_${"4".repeat(32)}` });
    const activityAt = new Date(Date.now() - 60_000).toISOString();
    const visit = { item, facts: { status: "done" as const, lastActivityAt: activityAt }, signal: lifetime.signal, isCurrent: () => true };
    function currentAttention(): studio.StudioAttention {
      if (!mountedAttention) throw new Error("Missing mounted attention source");
      return mountedAttention;
    }
    expect(await currentAttention().visit({ ...visit, facts: { ...visit.facts, status: "working" } })).toBe(false);
    expect(await currentAttention().visit({ ...visit, isCurrent: () => false })).toBe(false);
    expect(await currentAttention().visit({ ...visit, item: legacy })).toBe(false);
    expect(calls.filter(({ method }) => method === "set")).toHaveLength(0);
    await act(async () => { expect(await currentAttention().visit(visit)).toBe(true); });
    expect(calls.filter(({ method }) => method === "set")).toEqual([{ method: "set", input: { item,
      action: { type: "settle", reason: "visit", activityAt } } }]);
    fireEvent.click(screen.getByRole("tab", { name: "Settled today" }));
    const settled = within(await screen.findByRole("list", { name: "Settled today" }));
    expect(settled.getByText("Settled terminal")).toBeVisible();
    expect(settled.getByText("Opened")).toBeVisible();
    expect(screen.getByRole("treeitem", { name: "Archive, 4" })).toBeVisible();
  } finally {
    lifetime.abort();
    cleanup();
    await destroyTestPlatformDb(db);
  }
}, 30_000);

it("restarts history at page one when the bound port is replaced for the same owner", async () => {
  const original = new AbortController();
  const replacement = new AbortController();
  const held = Promise.withResolvers<void>();
  const stateFor = (chatId: string) => ({
    item: { kind: "chat", computerId, chatId }, snoozedAt: null, snoozedUntil: null, snooze: null,
    settledAt: null, settleReason: null, archivedAt: "2026-12-13T10:00:00Z", updatedAt: "2026-12-13T10:00:00Z", revision: 1, scopes: [],
  });
  const counts = async () => ({ archivedTotal: 2, snoozedTotal: 0, archived: {} });
  const retiredPort: studio.StudioAttentionSource["port"] = { counts, list: vi.fn(async (input) => {
    if (input.cursor) { await held.promise; return { states: [stateFor("retired-continuation")], nextCursor: null }; }
    return { states: [stateFor("original-archive")], nextCursor: "held_old_cursor" };
  }) };
  const currentPort: studio.StudioAttentionSource["port"] = { counts, list: vi.fn(async () => ({ states: [stateFor("current-archive")], nextCursor: null })) };
  const ownerKey = "fixture/owner/unchanged";
  const ref = { kind: "builtin", computerId: "local", path: "__inbox__" } as const;
  const unregister = studio.registerStudioInboxSurface();
  const Surface = studio.resolveTabSurface(ref)?.component;
  if (!Surface) throw new Error("Missing Inbox surface");
  const unbind = studio.studioHost.bind({ openTab: vi.fn(), openSettings: vi.fn() });
  studio.openStudioInbox("archive");
  function History({ source }: { source: studio.StudioAttentionSource }) {
    const attention = studio.useStudioAttention(source);
    if (!attention || !Surface) return null;
    return <studio.StudioInboxContext.Provider value={{ attention, titleFor: (item) => item.kind === "chat" ? item.chatId : undefined }}>
      <Surface tabId="fixture-inbox" active tabRef={ref} />
    </studio.StudioInboxContext.Provider>;
  }
  try {
    const { rerender } = render(<History source={{ ownerKey, signal: original.signal, port: retiredPort }} />);
    expect(await screen.findByText("original-archive")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(retiredPort.list).toHaveBeenLastCalledWith({ shelf: "archived", limit: 50, cursor: "held_old_cursor" }, expect.anything());
    rerender(<History source={{ ownerKey, signal: replacement.signal, port: currentPort }} />);
    expect(screen.queryByText("original-archive")).toBeNull();
    expect(currentPort.list).toHaveBeenCalledExactlyOnceWith({ shelf: "archived", limit: 50 }, expect.anything());
    expect(await screen.findByText("current-archive")).toBeVisible();
    await act(async () => held.resolve());
    expect(screen.queryByText("retired-continuation")).toBeNull();
  } finally { held.resolve(); original.abort(); replacement.abort(); cleanup(); unbind(); unregister?.(); }
});
