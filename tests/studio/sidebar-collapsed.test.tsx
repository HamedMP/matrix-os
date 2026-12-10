// @vitest-environment jsdom
// Hamed 2026-12-09 (studio-next-gaps.md, item 2): computer, project and kind groups collapse with the chevron and
// stay collapsed. Faults detected: the collapse lived in component state, so a reload or a second window (Web and
// Electron share the model) reopened every group; an unbounded record would grow with every key ever toggled.
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const KEY = "matrix.studio.sidebar.collapsed.v1";

async function load() {
  vi.resetModules();
  return import("../../packages/ui/src/studio/model/sidebar-collapsed");
}

describe("sidebar collapsed groups", () => {
  beforeEach(() => { localStorage.clear(); });

  it("toggles a group and remembers it across a reload", async () => {
    const first = await load();
    const { result } = renderHook(() => first.useSidebarCollapsed());
    act(() => result.current[1]("computer:primary"));
    expect(result.current[0]).toEqual({ "computer:primary": true });

    const reloaded = await load();
    const again = renderHook(() => reloaded.useSidebarCollapsed());
    expect(again.result.current[0]).toEqual({ "computer:primary": true });
    act(() => again.result.current[1]("computer:primary"));
    expect(again.result.current[0]).toEqual({});
    expect(JSON.parse(localStorage.getItem(KEY) ?? "{}")).toEqual({});
  });

  it("ignores corrupt or hostile storage and keeps working", async () => {
    localStorage.setItem(KEY, "{not json");
    const mod = await load();
    const { result } = renderHook(() => mod.useSidebarCollapsed());
    expect(result.current[0]).toEqual({});
    localStorage.setItem(KEY, JSON.stringify({ a: true, b: "yes", c: 1 }));
    const next = await load();
    expect(renderHook(() => next.useSidebarCollapsed()).result.current[0]).toEqual({ a: true });
  });

  it("keeps at most the newest 300 collapsed groups", async () => {
    const mod = await load();
    const { result } = renderHook(() => mod.useSidebarCollapsed());
    act(() => { for (let i = 0; i < 320; i += 1) result.current[1](`g${i}`); });
    const keys = Object.keys(result.current[0]);
    expect(keys).toHaveLength(300);
    expect(keys).not.toContain("g0");
    expect(keys).toContain("g319");
  });
});
