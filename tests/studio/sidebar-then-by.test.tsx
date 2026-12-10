// @vitest-environment jsdom
// Then by: Status · Folder · Nothing (Figma 97.2 `3617:2`); the sidebar ui-config contract accepts all three
// (herdr-parity bcec64d788). Faults detected: a choice not persisting (Folder lost on reload or another device), or an
// unknown persisted value crashing instead of reading as Status.
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { normalizeSidebarThenBy, useSidebarThenBy } from "@matrix-os/ui/studio";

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

  it("an unknown persisted value reads as Status", () => {
    expect(normalizeSidebarThenBy("sideways")).toBe("status");
    expect(normalizeSidebarThenBy(undefined)).toBe("status");
    expect(normalizeSidebarThenBy("folder")).toBe("folder");
    expect(normalizeSidebarThenBy("none")).toBe("none");
  });
});
