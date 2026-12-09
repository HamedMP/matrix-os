import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { resolveLaunchView, ViewListSchema, type ViewSummary } from "@matrix-os/contracts/view-registry";
import { createViewKillListClient, KILL_LIST_TTL_MS } from "../../packages/gateway/src/views/kill-list";
import { listViews } from "../../packages/gateway/src/views/registry";
import { viewPickerSections } from "../../packages/ui/src/view-picker/model";
import { viewDetailLine } from "../../packages/ui/src/views-plugins/model";

const sandboxed: ViewSummary = {
  id: "view:agents-first.main", title: "Agents first", description: "Agents as columns", icon: "app", tier: "sandboxed",
  publisher: "nima-dev", publisherVerified: false, version: "1.1.0", enabled: true, isDefault: false, permissions: [], state: "ready", skin: false,
};

function platform(body: () => unknown, status = 200) {
  const calls: string[] = [];
  const fetcher = vi.fn(async (url: URL | RequestInfo, init?: RequestInit) => {
    calls.push(String(url));
    expect((init?.headers as Record<string, string>).authorization).toBe("Bearer up-token");
    return new Response(JSON.stringify(body()), { status });
  }) as unknown as typeof fetch;
  return { fetcher, calls };
}

describe("view kill list (B6)", () => {
  // Fault: a killed view still launches from the picker.
  it("marks a killed installed view with its reason, keeps it out of the picker, and never kills a built-in", async () => {
    const list = await listViews({
      disabled: async () => new Set(),
      installed: async () => ({ items: [sandboxed], excluded: [] }),
      killed: async () => new Map([["view:agents-first.main", "security" as const], ["studio", "security" as const]]),
    });
    expect(ViewListSchema.parse(list)).toBeTruthy();
    const view = list.items.find((item) => item.id === "view:agents-first.main")!;
    expect(view).toMatchObject({ state: "killed", enabled: false, killReason: "security" });
    expect(list.items.find((item) => item.id === "studio")).toMatchObject({ state: "ready" });
    expect(viewPickerSections(list).flatMap((section) => section.rows).map((item) => item.id)).not.toContain("view:agents-first.main");
    expect(viewDetailLine(view)).toContain("stopped by Matrix (a security problem)");
    // A persisted choice of a killed view opens the default view instead, with the reason.
    expect(resolveLaunchView(list, "view:agents-first.main")).toEqual({ id: "studio", refused: "killed", killReason: "security" });
    expect(resolveLaunchView(list, "desktop")).toEqual({ id: "desktop", refused: null });
    expect(resolveLaunchView(null, "view:agents-first.main")).toEqual({ id: "studio", refused: "missing" });
  });

  it("caches the platform list for an hour and keeps the last list when a refresh fails", async () => {
    let now = 0;
    let fail = false;
    const { fetcher, calls } = platform(() => { if (fail) throw new Error("boom"); return { version: 1, views: [{ id: "view:bad.main", reason: "abuse" }] }; });
    const client = createViewKillListClient({ platformInternalUrl: "http://platform:9000", handle: "alice", upgradeToken: "up-token", fetch: fetcher, now: () => now });
    // The first fetch starts at boot, before any request.
    expect(calls).toEqual(["http://platform:9000/internal/containers/alice/view-kill-list"]);
    await client.settled();
    expect([...(await client.killed()).keys()]).toEqual(["view:bad.main"]);
    now = KILL_LIST_TTL_MS - 1;
    await client.killed();
    expect(calls).toHaveLength(1);
    now = KILL_LIST_TTL_MS;
    fail = true;
    await client.killed();
    await client.settled();
    expect([...(await client.killed()).keys()]).toEqual(["view:bad.main"]);
    expect(calls).toHaveLength(2);
  });

  it("reports additions, reason changes, and removals from recurring kill-list refreshes", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const id = "view:bad.main";
    let now = 0;
    let reason: "abuse" | "policy" | null = "abuse";
    const { fetcher } = platform(() => ({ version: 1, views: reason ? [{ id, reason }] : [] }));
    const client = createViewKillListClient({
      platformInternalUrl: "http://platform:9000", handle: "alice", upgradeToken: "up-token", fetch: fetcher, now: () => now,
    });
    const changes = vi.fn();
    const stop = client.watch(changes);
    try {
      await client.settled();
      expect(changes).toHaveBeenNthCalledWith(1, [id]);
      reason = "policy";
      now += KILL_LIST_TTL_MS;
      await vi.advanceTimersByTimeAsync(60_000);
      await client.settled();
      expect(changes).toHaveBeenNthCalledWith(2, [id]);
      expect((await client.killed()).get(id)).toBe("policy");
      reason = null;
      now += KILL_LIST_TTL_MS;
      await vi.advanceTimersByTimeAsync(60_000);
      await client.settled();
      expect(changes).toHaveBeenNthCalledWith(3, [id]);
      expect((await client.killed()).has(id)).toBe(false);
    } finally {
      stop();
      vi.useRealTimers();
    }
  });

  // Fault: a hung platform makes views.list time out, hiding even the built-ins.
  it("answers at once while the platform hangs", async () => {
    const fetcher = vi.fn(() => new Promise<Response>(() => undefined)) as unknown as typeof fetch;
    const client = createViewKillListClient({ platformInternalUrl: "http://p", handle: "alice", upgradeToken: "up-token", fetch: fetcher });
    const started = Date.now();
    expect((await client.killed()).size).toBe(0);
    expect(Date.now() - started).toBeLessThan(100);
  });

  it("is empty without a platform, and refuses a malformed list", async () => {
    expect((await createViewKillListClient({}).killed()).size).toBe(0);
    const { fetcher } = platform(() => ({ version: 1, views: [{ id: "not a view id", reason: "abuse" }] }));
    const client = createViewKillListClient({ platformInternalUrl: "http://p", handle: "alice", upgradeToken: "up-token", fetch: fetcher });
    await client.settled();
    expect((await client.killed()).size).toBe(0);
  });
});
