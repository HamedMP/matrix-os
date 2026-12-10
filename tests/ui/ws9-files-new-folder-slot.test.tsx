// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { requestFilesNewFolder, useFilesNewFolderRequest } from "../../packages/ui/src/files/new-folder-slot";

/**
 * Studio's New… › New folder hands its target to the Files that opens next. Files takes it once: a second
 * Files (or the next time Files opens) never creates another folder, and an unclaimed request expires.
 */
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("Files › New folder hand-off", () => {
  it("gives the Files that opens next one New folder request, then clears it", () => {
    act(() => requestFilesNewFolder({ computerId: "computer:primary", project: { id: "p1", slug: "site" } }));
    // FilesExplorer reads the request during the render that receives it; the claim clears it after.
    const seen: unknown[] = [];
    renderHook(() => { const request = useFilesNewFolderRequest(); seen.push(request); return request; });
    expect(seen[0]).toEqual({ location: { computerId: "computer:primary", path: "" }, project: { id: "p1", slug: "site" }, action: "new-folder" });
    expect(seen.at(-1)).toBeNull();
    // Claimed: a later Files mount gets nothing (no second folder).
    expect(renderHook(() => useFilesNewFolderRequest()).result.current).toBeNull();
  });

  it("leaves the request for the foreground Files when this one is in the background", () => {
    act(() => requestFilesNewFolder({ computerId: "computer:primary", project: null }));
    expect(renderHook(() => useFilesNewFolderRequest(false)).result.current).toBeNull();
    const seen: unknown[] = [];
    renderHook(() => { const request = useFilesNewFolderRequest(); seen.push(request); return request; });
    expect(seen[0]).toMatchObject({ action: "new-folder" });
  });

  it("drops a request no Files claimed within a few seconds", () => {
    vi.useFakeTimers();
    act(() => requestFilesNewFolder({ computerId: "computer:primary", project: null }));
    act(() => { vi.advanceTimersByTime(15_000); });
    expect(renderHook(() => useFilesNewFolderRequest()).result.current).toBeNull();
  });
});
