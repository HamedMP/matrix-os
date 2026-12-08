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
