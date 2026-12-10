// @vitest-environment jsdom
// Then by: Folder before the ui-config contract allows it (Figma 97.2; herdr-parity owns the contract value). Faults
// detected: choosing Folder patching a value the contract refuses (losing the choice), Status/Nothing no longer
// persisting, or an unknown persisted value crashing instead of reading as Status.
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { normalizeSidebarThenBy, useSidebarThenBy } from "@matrix-os/ui/studio";

describe("useSidebarThenBy", () => {
  it("keeps Folder for the session without patching; Status and Nothing patch as before", () => {
    const patch = vi.fn();
    const { result, rerender } = renderHook(({ persisted }) => useSidebarThenBy(persisted, patch), { initialProps: { persisted: "status" as unknown } });
    expect(result.current[0]).toBe("status");
    act(() => result.current[1]("folder"));
    expect(result.current[0]).toBe("folder");
    expect(patch).not.toHaveBeenCalled();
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
