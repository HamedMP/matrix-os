// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useOrganizationDriveFallback } from "../../shell/src/components/file-browser/use-organization-drive-fallback";
import { useOrganizationDriveNavigation } from "../../shell/src/stores/organization-drive-navigation";

const DRIVE = "8b0f6a52-7f1e-4b7e-9a51-2a1f3c4d5e6f";

/**
 * Codex r2 P1: with WS-9 on, the Web Files window is the shared explorer, which can't
 * show Organization Drives, and nothing took drive links. A drive link for this window's
 * identity now keeps today's Files (which consumes the link and opens the drive).
 */
describe("WS-9 Web Files keeps Organization Drives links working", () => {
  afterEach(() => { useOrganizationDriveNavigation.setState({ request: null }); });

  it("switches this window to today's Files when a drive link for its identity arrives, and stays there", () => {
    const { result } = renderHook(() => useOrganizationDriveFallback("owner-1"));
    expect(result.current).toBe(false);
    act(() => { useOrganizationDriveNavigation.getState().open(DRIVE, "owner-1"); });
    expect(result.current).toBe(true);
    // Today's Files consumes the link; the window stays on it.
    act(() => { useOrganizationDriveNavigation.setState({ request: null }); });
    expect(result.current).toBe(true);
  });

  it("ignores a drive link for another identity", () => {
    const { result } = renderHook(() => useOrganizationDriveFallback("owner-1"));
    act(() => { useOrganizationDriveNavigation.getState().open(DRIVE, "owner-2"); });
    expect(result.current).toBe(false);
  });
});
