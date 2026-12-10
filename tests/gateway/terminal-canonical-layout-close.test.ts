import { mkdir, mkdtemp, rename, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { TerminalWindowLayoutStore } from "../../packages/gateway/src/shell/terminal-window-layout-store.js";
import { createTerminalWorkspaceRoutes, type TerminalWorkspaceRouteRuntime } from "../../packages/gateway/src/shell/workspace-routes.js";
import { TerminalRuntimeError } from "@matrix-os/terminal-runtime";

it("prunes a confirmed canonical close across windows and stale saves while preserving failed closes and reused refs", async () => {
  const homePath = await mkdtemp(join(tmpdir(), "matrix-canonical-close-"));
  const workspaceId = "tws_0123456789abcdef0123456789abcdef";
  const tabId = "tt_0123456789abcdef0123456789abcdef";
  const sessionId = `${workspaceId}:${tabId}`;
  const layoutA = "term-layout_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const layoutB = "term-layout_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const target = { type: "pane" as const, id: "p1", cwd: "projects", sessionId };
  const sibling = { type: "pane" as const, id: "p2", cwd: "projects", sessionId: "another-shell" };
  const single = { tabs: [{ id: "one", label: "One", paneTree: target }], activeTabId: "one" };
  const split = { tabs: [{ id: "two", label: "Two", paneTree: {
    type: "split" as const, direction: "horizontal" as const, ratio: 0.5, children: [target, sibling],
  } }], activeTabId: "two" };
  let live = true;
  let available = false;
  const listCanonicalWorkspaces = async () => [{ id: workspaceId, tabs: live ? [{ id: tabId }] : [] }];
  const openStore = () => new TerminalWindowLayoutStore({ homePath, listCanonicalWorkspaces });
  try {
    const store = openStore();
    const runtime = {
      async deleteTab() {
        if (!available) throw new TerminalRuntimeError("unavailable");
        if (!live) throw new TerminalRuntimeError("not_found");
        live = false;
      },
    } as unknown as TerminalWorkspaceRouteRuntime;
    const app = createTerminalWorkspaceRoutes({ runtime, layoutStore: store, terminalOwnerIds: ["owner"],
      getPrincipal: () => ({ userId: "owner", source: "jwt" }),
    });
    const close = () => app.request(`/workspaces/${workspaceId}/tabs/${tabId}`, { method: "DELETE" });
    await store.put(layoutA, 0, single);
    await store.put(layoutB, 0, split);
    expect((await close()).status).toBe(503);
    expect((await store.get(layoutA)).layout).toEqual(single);
    available = true;
    expect((await close()).status).toBe(204);
    const restored = openStore();
    const afterClose = await restored.get(layoutA);
    expect(afterClose.layout.tabs).toEqual([]);
    expect((await restored.get(layoutB)).layout.tabs[0]?.paneTree).toEqual(sibling);
    expect((await close()).status).toBe(204);
    expect((await restored.get(layoutA)).revision).toBe(afterClose.revision);
    const stale = await restored.put(layoutA, afterClose.revision, single);
    expect(stale.layout.tabs).toEqual([]);
    live = true;
    expect((await restored.put(layoutA, stale.revision, single)).layout).toEqual(single);
  } finally {
    await rm(homePath, { recursive: true, force: true });
  }
});


it("finishes confirmed cleanup after a file failure and preserves recovery views while inventory is offline", async () => {
  const homePath = await mkdtemp(join(tmpdir(), "matrix-layout-recovery-"));
  const ref = { workspaceId: "tws_0123456789abcdef0123456789abcdef", tabId: "tt_0123456789abcdef0123456789abcdef" };
  const layoutId = "term-layout_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const pane = { type: "pane", id: "p", cwd: "~", sessionId: `${ref.workspaceId}:${ref.tabId}` };
  const original = { tabs: [{ id: "old", label: "Shell", paneTree: pane }], activeTabId: "old" };
  const statePath = join(homePath, "system", "terminal-window-layouts.json");
  let online = true;
  let live = true;
  const open = () => new TerminalWindowLayoutStore({ homePath, listCanonicalWorkspaces: async () => {
    if (!online) throw new TerminalRuntimeError("unavailable");
    return [{ id: ref.workspaceId, tabs: live ? [{ id: ref.tabId }] : [] }];
  } });
  try {
    const store = open();
    await store.put(layoutId, 0, original);
    await expect(store.deleteCanonicalTab(ref, async () => {
      live = false;
      await rename(statePath, statePath + ".backup");
      await mkdir(statePath);
    })).rejects.toThrow();
    await rmdir(statePath);
    await rename(statePath + ".backup", statePath);
    online = false;
    const restarted = open();
    expect((await restarted.get(layoutId)).layout).toEqual(original);
    online = true;
    const pruned = await restarted.get(layoutId);
    expect(pruned.layout.tabs).toEqual([]);
    expect((await open().get(layoutId)).revision).toBe(pruned.revision);
    const unknown = { ...ref, tabId: "tt_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" };
    await expect(restarted.deleteCanonicalTab(unknown, async () => { throw new TerminalRuntimeError("not_found"); })).rejects.toMatchObject({ code: "not_found" });
  } finally { await rm(homePath, { recursive: true, force: true }); }
});

it("keeps an unconfirmed pane when inventory briefly omits it during a failing runtime close", async () => {
  const homePath = await mkdtemp(join(tmpdir(), "matrix-layout-pending-"));
  const ref = { workspaceId: "tws_0123456789abcdef0123456789abcdef", tabId: "tt_0123456789abcdef0123456789abcdef" };
  const id = "term-layout_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const layout = { tabs: [{ id: "one", label: "One", paneTree: { type: "pane", id: "p", cwd: "~", sessionId: `${ref.workspaceId}:${ref.tabId}` } }], activeTabId: "one" };
  let listed = true;
  const store = () => new TerminalWindowLayoutStore({ homePath, listCanonicalWorkspaces: async () => [{ id: ref.workspaceId, tabs: listed ? [{ id: ref.tabId }] : [] }] });
  try {
    const mounted = store();
    await mounted.put(id, 0, layout);
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const closing = mounted.deleteCanonicalTab(ref, async () => {
      listed = false;
      started.resolve();
      await finish.promise;
      throw new TerminalRuntimeError("unavailable");
    });
    try {
      await started.promise;
      const during = await Promise.race([
        mounted.get(id),
        new Promise<null>((resolve) => { setTimeout(() => resolve(null), 2_000).unref(); }),
      ]);
      expect(during?.layout).toEqual(layout);
    } finally {
      finish.resolve();
      await expect(closing).rejects.toThrow();
    }
    expect((await store().get(id)).layout).toEqual(layout);
  } finally { await rm(homePath, { recursive: true, force: true }); }
});

it("retains a replacement that reused the ref before the original End reply", async () => {
  const homePath = await mkdtemp(join(tmpdir(), "matrix-layout-reused-"));
  const ref = { workspaceId: "tws_0123456789abcdef0123456789abcdef", tabId: "tt_0123456789abcdef0123456789abcdef" };
  const id = "term-layout_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const layout = { tabs: [{ id: "new", label: "Replacement", paneTree: { type: "pane", id: "p", cwd: "~", sessionId: `${ref.workspaceId}:${ref.tabId}` } }], activeTabId: "new" };
  const store = new TerminalWindowLayoutStore({ homePath, listCanonicalWorkspaces: async () => [{ id: ref.workspaceId, tabs: [{ id: ref.tabId }] }] });
  try {
    await store.deleteCanonicalTab(ref, async () => { await store.put(id, 0, layout); });
    expect((await store.get(id)).layout).toEqual(layout);
  } finally { await rm(homePath, { recursive: true, force: true }); }
});
