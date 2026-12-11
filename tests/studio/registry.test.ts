// Outcome: every workstream can mount into Studio with one line, and Studio stays stable when they do.
// Faults detected: two workstreams silently claiming one id, unbounded registration, rail order drifting
// with registration order, flag-off items rendered disabled instead of hidden.
import { afterEach, describe, expect, it, vi } from "vitest";
import { Bot, Settings, SquareTerminal, Users } from "lucide-react";
import { createRegistry, railItems, registerRailItem, STUDIO_REGISTRY_CAP, visibleEntries } from "@matrix-os/ui/studio";

afterEach(() => railItems.clear());

describe("studio registries", () => {
  it("throws on a duplicate id", () => {
    const registry = createRegistry<{ id: string }>("test");
    registry.register({ id: "a" });
    expect(() => registry.register({ id: "a" })).toThrow(/duplicate/);
  });

  it("throws on the 201st entry", () => {
    const registry = createRegistry<{ id: string }>("test");
    for (let i = 0; i < STUDIO_REGISTRY_CAP; i += 1) registry.register({ id: `e${i}` });
    expect(() => registry.register({ id: "one-too-many" })).toThrow(/full/);
  });

  it("unregister frees the id and notifies subscribers with a new snapshot", () => {
    const registry = createRegistry<{ id: string }>("test");
    let calls = 0;
    registry.subscribe(() => { calls += 1; });
    const off = registry.register({ id: "a" });
    const before = registry.list();
    off();
    expect(registry.list()).not.toBe(before);
    expect(registry.list()).toEqual([]);
    expect(calls).toBe(2);
    expect(() => registry.register({ id: "a" })).not.toThrow();
  });

  it("keeps the fixed rail order regardless of registration order", () => {
    registerRailItem({ id: "settings", label: "Settings", icon: Settings });
    registerRailItem({ id: "team", label: "Team", icon: Users });
    registerRailItem({ id: "agents", label: "Agents", icon: Bot });
    registerRailItem({ id: "studio", label: "Studio", icon: SquareTerminal });
    expect(railItems.list().map((item) => item.id)).toEqual(["studio", "agents", "team", "settings"]);
  });

  it("hides items whose owner flag is off", () => {
    registerRailItem({ id: "studio", label: "Studio", icon: SquareTerminal });
    registerRailItem({ id: "agents", label: "Agents", icon: Bot, flag: "studio_v2_agents" });
    const visible = visibleEntries(railItems.list(), (flag) => flag !== "studio_v2_agents");
    expect(visible.map((item) => item.id)).toEqual(["studio"]);
  });

  // Fault: listeners grew without bound (only entries were capped).
  it("caps listeners and refuses extra subscribers without throwing", async () => {
    const { createRegistry, MAX_REGISTRY_LISTENERS } = await import("@matrix-os/ui/studio");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const reg = createRegistry<{ id: string }>("listener-cap");
    const unsubs = Array.from({ length: MAX_REGISTRY_LISTENERS }, () => reg.subscribe(() => undefined));
    const late = vi.fn();
    reg.subscribe(late);
    reg.register({ id: "a" });
    expect(late).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    unsubs[0]!();
    const now = vi.fn();
    reg.subscribe(now);
    reg.register({ id: "b" });
    expect(now).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("tab surface registration", () => {
  it("accepts any __name__ built-in, refuses retired __workspace__ and bad paths", async () => {
    const { registerTabSurface, tabSurfaces, resolveTabSurface } = await import("@matrix-os/ui/studio");
    const component = () => null;
    try {
      const off = registerTabSurface({ id: "brain", kind: "builtin", path: "__brain__", component });
      expect(resolveTabSurface({ kind: "builtin", computerId: "local", path: "__brain__" })?.id).toBe("brain");
      expect(() => registerTabSurface({ id: "brain-2", kind: "builtin", path: "__brain__", component })).toThrow(/duplicates/);
      expect(() => registerTabSurface({ id: "ws", kind: "builtin", path: "__workspace__", component })).toThrow(/invalid built-in/);
      expect(() => registerTabSurface({ id: "bad", kind: "builtin", path: "../x", component })).toThrow(/invalid built-in/);
      off();
    } finally {
      tabSurfaces.clear();
    }
  });

  it("tab refs accept new built-ins and refuse __workspace__", async () => {
    const { StudioTabRefSchema } = await import("@matrix-os/contracts/studio");
    expect(StudioTabRefSchema.safeParse({ kind: "builtin", computerId: "local", path: "__discover__" }).success).toBe(true);
    expect(StudioTabRefSchema.safeParse({ kind: "builtin", computerId: "local", path: "__workspace__" }).success).toBe(false);
  });
});

describe("studio host", () => {
  it("refuses an unavailable or replaced Desktop destination without replaying it", async () => {
    const { host, bindDesktopDestination } = (await import("@matrix-os/ui/studio")).createStudioHost();
    const unbound = host.showDesktop;
    expect(unbound?.()).toBe(false);

    const first = vi.fn(() => true);
    const releaseFirst = bindDesktopDestination(first);
    const origin = host.showDesktop;
    expect(first).not.toHaveBeenCalled();
    expect(unbound?.()).toBe(false);
    expect(origin?.()).toBe(true);

    const second = vi.fn(() => false);
    const releaseSecond = bindDesktopDestination(second);
    expect(origin?.()).toBe(false);
    expect(first).toHaveBeenCalledOnce();
    expect(second).not.toHaveBeenCalled();
    releaseFirst.release();
    expect(host.showDesktop?.()).toBe(false);
    expect(second).toHaveBeenCalledOnce();
    const current = host.showDesktop;
    releaseSecond.release();
    expect(current?.()).toBe(false);
    expect(second).toHaveBeenCalledOnce();
  });

  it("invalidates an old Desktop destination even if a host implementation is mounted again", async () => {
    const { host, bind } = (await import("@matrix-os/ui/studio")).createStudioHost();
    const showDesktop = vi.fn(() => true);
    const impl = { openTab: () => undefined, openSettings: () => undefined, showDesktop };
    const releaseFirst = bind(impl);
    const origin = host.showDesktop;
    const releaseSecond = bind(impl);
    expect(origin?.()).toBe(false);
    expect(showDesktop).not.toHaveBeenCalled();
    releaseFirst();
    expect(host.showDesktop?.()).toBe(true);
    expect(showDesktop).toHaveBeenCalledOnce();
    releaseSecond();
    expect(host.showDesktop?.()).toBe(false);
  });

  it("keeps the requested account pool when the host binds after a terminal action", async () => {
    const { createStudioHost, openSettings } = await import("@matrix-os/ui/studio");
    const { host, bind } = createStudioHost();
    const opened = vi.fn();
    host.openSettings("agents-providers", { pool: "codex" });
    const unbind = bind({ openTab: () => undefined, openSettings: opened });
    expect(opened).toHaveBeenLastCalledWith("agents-providers", { pool: "codex" });
    host.openSettings("agents-providers", { pool: "pi" });
    expect(opened).toHaveBeenLastCalledWith("agents-providers", { pool: "pi" });
    host.openSettings("shortcuts");
    expect(opened).toHaveBeenLastCalledWith("shortcuts");
    unbind();
    expect(typeof openSettings).toBe("function");
  });

  it("queues calls until the shell binds, then runs them in order; bounded", async () => {
    const { createStudioHost } = await import("@matrix-os/ui/studio");
    const handle = createStudioHost();
    for (let i = 0; i < 25; i += 1) handle.host.openTab({ kind: "chat", computerId: "local", chatId: `c${i}` });
    handle.host.openSettings("shortcuts");
    handle.host.openSettings("../bad");
    const opened: string[] = [];
    const unbind = handle.bind({ openTab: (ref) => opened.push(ref.kind === "chat" ? ref.chatId : ref.kind), openSettings: (id) => opened.push(`settings:${id}`) });
    expect(opened).toHaveLength(20);
    expect(opened.at(-1)).toBe("settings:shortcuts");
    handle.host.openTab({ kind: "builtin", computerId: "local", path: "__team__", params: { organizationId: "acme" } });
    expect(opened.at(-1)).toBe("builtin");
    unbind();
  });

  // WS-14 (Web dock on e500): the Dock command hid the overlay but nothing could show its right-panel tab.
  it("openRightPanel opens a registered right-panel tab, queued until the shell binds; invalid ids are refused", async () => {
    const { createStudioHost } = await import("@matrix-os/ui/studio");
    const handle = createStudioHost();
    handle.host.openRightPanel?.("voice-dock");
    handle.host.openRightPanel?.("../bad");
    const opened: string[] = [];
    const unbind = handle.bind({ openTab: () => undefined, openSettings: () => undefined, openRightPanel: (tab) => opened.push(tab) });
    expect(opened).toEqual(["voice-dock"]);
    handle.host.openRightPanel?.("files");
    expect(opened).toEqual(["voice-dock", "files"]);
    unbind();
  });

  it("built-in params are bounded and part of the tab key", async () => {
    const { StudioTabRefSchema, studioTabKey } = await import("@matrix-os/contracts/studio");
    const ok = { kind: "builtin", computerId: "local", path: "__team__", params: { organizationId: "3f0c2a8e-1d4b-4c55-9a77-0e2d9b1c4f10" } };
    expect(StudioTabRefSchema.safeParse(ok).success).toBe(true);
    const nine = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`k${i}`, "v"]));
    expect(StudioTabRefSchema.safeParse({ ...ok, params: nine }).success).toBe(false);
    expect(StudioTabRefSchema.safeParse({ ...ok, params: { organizationId: "../etc" } }).success).toBe(false);
    const a = StudioTabRefSchema.parse({ ...ok, params: { organizationId: "a" } });
    const b = StudioTabRefSchema.parse({ ...ok, params: { organizationId: "b" } });
    expect(studioTabKey(a)).not.toBe(studioTabKey(b));
  });

  // fid-team (folder page, Figma 99.1; agreed with WS-3): exactly one key, 'path', holds a canonical home-relative folder.
  it("a 'path' param carries a canonical home-relative folder; every other key keeps the slug/UUID rule", async () => {
    const { StudioTabRefSchema, studioTabKey, isHomeRelativeFolderPath } = await import("@matrix-os/contracts/studio");
    const folder = (path: string) => ({ kind: "builtin", computerId: "computer:primary", path: "__folder__", params: { path } });
    for (const ok of ["", "code", "code/Kiki Tools", "Documents/R&D=2026", "a/b.c/d-e_f"]) expect(StudioTabRefSchema.safeParse(folder(ok)).success).toBe(true);
    for (const bad of ["/etc", "../x", "code/../..", "code//x", "code/./x", "code/", "a\\b", "a\u0000b", "a\u001fb", "x".repeat(1025)]) {
      expect(StudioTabRefSchema.safeParse(folder(bad)).success).toBe(false);
      expect(isHomeRelativeFolderPath(bad)).toBe(false);
    }
    expect(StudioTabRefSchema.safeParse({ kind: "builtin", computerId: "local", path: "__team__", params: { organizationId: "code/x" } }).success).toBe(false);
    expect(studioTabKey(StudioTabRefSchema.parse(folder("a&path=b")))).not.toBe(studioTabKey(StudioTabRefSchema.parse(folder("a"))));
  });

  it("a stored tab with today's params still parses and keeps its key", async () => {
    const { StudioTabRefSchema, studioTabKey } = await import("@matrix-os/contracts/studio");
    const stored = { kind: "builtin", computerId: "local", path: "__team__", params: { organizationId: "3f0c2a8e-1d4b-4c55-9a77-0e2d9b1c4f10" } };
    expect(StudioTabRefSchema.parse(stored)).toEqual(stored);
    expect(studioTabKey(StudioTabRefSchema.parse(stored))).toBe("builtin|local|__team__||organizationId=3f0c2a8e-1d4b-4c55-9a77-0e2d9b1c4f10");
  });
});
