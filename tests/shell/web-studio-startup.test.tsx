// @vitest-environment jsdom
// Outcome: launch links work in Studio as on Web Desktop, built-ins included.
// Faults detected: a built-in launch link (Files, Terminal) ignored because Studio's app list lacked built-ins;
// a Settings link opening a broken tab instead of the overlay.
import React from "react";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWindowManager } from "../../shell/src/hooks/useWindowManager";
import { useDesktopMode } from "../../shell/src/stores/desktop-mode";

vi.mock("@/components/desktop/useDesktopBootstrap", () => ({ useDesktopBootstrap: () => ({ settled: true, navigationChangedRef: { current: true } }) }));
vi.mock("@/api/apps", () => ({ appsQueryOptions: () => ({ queryKey: ["startup-apps"], queryFn: async () => [] }) }));

import { useWebStudioStartup } from "../../shell/src/components/studio/use-web-studio-startup";

beforeEach(() => {
  useWindowManager.setState(useWindowManager.getInitialState(), true);
  useDesktopMode.setState({ _hydrated: true });
});
afterEach(cleanup);

function wrapper({ children }: { children: React.ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
}
const open = (name: string, path: string) => useWindowManager.getState().openWindow(name, path, 0);

describe("Web Studio startup", () => {
  it("a launch link to a built-in opens it", async () => {
    renderHook(() => useWebStudioStartup({ launchAppPath: "__file-browser__", sessionId: "launch-files", openSettings: vi.fn(), open }), { wrapper });
    await waitFor(() => expect(useWindowManager.getState().windows.map((w) => w.path)).toEqual(["__file-browser__"]));
  });

  it("a Settings launch link opens the overlay, not a tab", async () => {
    const openSettings = vi.fn();
    renderHook(() => useWebStudioStartup({ launchAppPath: "__settings__", sessionId: "launch-settings", openSettings, open }), { wrapper });
    await waitFor(() => expect(openSettings).toHaveBeenCalled());
    expect(useWindowManager.getState().windows).toEqual([]);
  });
});
