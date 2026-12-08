// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useOrganizationDriveFallback } from "../../shell/src/components/file-browser/use-organization-drive-fallback";
import { useOrganizationDriveNavigation } from "../../shell/src/stores/organization-drive-navigation";

const DRIVE = "8b0f6a52-7f1e-4b7e-9a51-2a1f3c4d5e6f";

/**
 * Codex r2/r3 P1: with WS-9 on, the Web Files window is the shared explorer, which can't
 * show Organization Drives. A drive link for this window's identity, or the explorer's
 * "Organization drives" sidebar entry, keeps today's Files (which shows the drives).
 */
describe("WS-9 Web Files keeps Organization Drives reachable", () => {
  afterEach(() => { useOrganizationDriveNavigation.setState({ request: null }); });

  it("switches this window to today's Files when a drive link for its identity arrives, and stays there", () => {
    const { result } = renderHook(() => useOrganizationDriveFallback("owner-1"));
    expect(result.current.showingDrives).toBe(false);
    act(() => { useOrganizationDriveNavigation.getState().open(DRIVE, "owner-1"); });
    expect(result.current.showingDrives).toBe(true);
    expect(result.current.fromSidebar).toBe(false);
    // Today's Files consumes the link; the window stays on it.
    act(() => { useOrganizationDriveNavigation.setState({ request: null }); });
    expect(result.current.showingDrives).toBe(true);
  });

  it("ignores a drive link for another identity", () => {
    const { result } = renderHook(() => useOrganizationDriveFallback("owner-1"));
    act(() => { useOrganizationDriveNavigation.getState().open(DRIVE, "owner-2"); });
    expect(result.current.showingDrives).toBe(false);
  });

  it("opens today's drive view from the sidebar entry", () => {
    const { result } = renderHook(() => useOrganizationDriveFallback("owner-1"));
    act(() => { result.current.openDrives(); });
    expect(result.current.showingDrives).toBe(true);
    expect(result.current.fromSidebar).toBe(true);
  });
});
