// @vitest-environment jsdom
// Then by: Status · Folder · Nothing (Figma 97.2 `3617:2`); the sidebar ui-config contract accepts all three
// (herdr-parity bcec64d788). Faults detected: a choice not persisting (Folder lost on reload or another device), or an
// unknown persisted value crashing instead of reading as Status.
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { clearLegacySidebarConfig, normalizeSidebarThenBy, useSidebarThenBy } from "@matrix-os/ui/studio";

describe("useSidebarThenBy", () => {
  it("persists every choice, Folder included, and reads the persisted value back", () => {
    const patch = vi.fn();
    const { result, rerender } = renderHook(({ persisted }) => useSidebarThenBy(persisted, patch), { initialProps: { persisted: "status" as unknown } });
    expect(result.current[0]).toBe("status");
    act(() => result.current[1]("folder"));
    expect(patch).toHaveBeenCalledWith({ thenBy: "folder" });
    rerender({ persisted: "folder" });
    expect(result.current[0]).toBe("folder");
    act(() => result.current[1]("none"));
    expect(patch).toHaveBeenCalledWith({ thenBy: "none" });
    rerender({ persisted: "none" });
    expect(result.current[0]).toBe("none");
  });

  // ui-review (slice 1b): the unshipped slice-1 localStorage config is cleared once when a host's sidebar starts.
  it("clears the slice-1 localStorage keys once and leaves other keys alone", () => {
    localStorage.setItem("matrix.studio.sidebar.config.v1:owner_a", "{}");
    localStorage.setItem("matrix.studio.sidebar.config.v1:owner_b", "{}");
    localStorage.setItem("matrix.studio.sidebar.collapsed", "{}");
    renderHook(() => useSidebarThenBy("status", vi.fn()));
    expect(localStorage.getItem("matrix.studio.sidebar.config.v1:owner_a")).toBeNull();
    expect(localStorage.getItem("matrix.studio.sidebar.config.v1:owner_b")).toBeNull();
    expect(localStorage.getItem("matrix.studio.sidebar.collapsed")).toBe("{}");
    expect(clearLegacySidebarConfig(undefined)).toBe(0);
    const throwing = { get length(): number { throw new Error("SecurityError"); } } as unknown as Storage;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(clearLegacySidebarConfig(throwing)).toBe(0);
    warn.mockRestore();
  });

  it("an unknown persisted value reads as Status", () => {
    expect(normalizeSidebarThenBy("sideways")).toBe("status");
    expect(normalizeSidebarThenBy(undefined)).toBe("status");
    expect(normalizeSidebarThenBy("folder")).toBe("folder");
    expect(normalizeSidebarThenBy("none")).toBe("none");
  });
});
