// @vitest-environment jsdom
// Outcome (D68, WS-8 consumer): on Web Studio, opening the Matrix Store from ⌘K selects the Apps rail
// and shows the Apps pane (Figma 79.1 left column) beside the Store; the owner can then pick another
// rail and it stays picked.
// Faults detected: the Store window leaving the Computers pane in the sidebar; the rail snapping back to
// Apps on every render after the owner chose Studio.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render as rtlRender, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

function render(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return rtlRender(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

vi.mock("@/components/Desktop", () => ({ Desktop: () => <div data-testid="web-desktop" /> }));
vi.mock("@/components/studio/WebTabSurfaces", () => ({
  WebTabSurface: ({ win, active }: { win: { path: string }; active: boolean }) => <div data-testid="surface">{`${win.path}:${active ? "active" : "bg"}`}</div>,
}));
vi.mock("@/components/Settings", () => ({ Settings: () => null }));
vi.mock("@/components/studio/use-web-studio-startup", () => ({ useWebStudioStartup: () => undefined }));
vi.mock("@/components/studio/WebAppsPage", () => ({ WebAppsPage: () => null }));
vi.mock("@/api/apps", () => ({ appsQueryOptions: () => ({ queryKey: ["apps-test"], queryFn: async () => [] }) }));
vi.mock("@/lib/posthog-client", () => ({ getShellFeatureFlagSource: () => undefined }));

let WebViewHost: typeof import("../../shell/src/components/studio/WebViewHost").WebViewHost;
let useWebStudioShell: typeof import("../../shell/src/stores/studio/studio-shell").useWebStudioShell;
let useWindowManager: typeof import("../../shell/src/hooks/useWindowManager").useWindowManager;

beforeAll(async () => {
  vi.stubEnv("NEXT_PUBLIC_MATRIX_FLAGS", "studio_v2,studio_v2_shell,studio_v2_store");
  ({ WebViewHost } = await import("../../shell/src/components/studio/WebViewHost"));
  ({ useWebStudioShell } = await import("../../shell/src/stores/studio/studio-shell"));
  ({ useWindowManager } = await import("../../shell/src/hooks/useWindowManager"));
  (await import("@matrix-os/ui/studio")).registerStudioBuiltins();
});

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  localStorage.clear();
  useWebStudioShell.setState({ active: true, lastNonStudioView: "desktop" });
  useWindowManager.setState({ windows: [], focusedWindowId: null });
});
afterEach(cleanup);

describe("Web Studio: the Matrix Store's home rail", () => {
  it("opening the Matrix Store selects Apps with the Apps pane; picking Studio afterwards is kept", async () => {
    const { studioCommands, studioHost } = await import("@matrix-os/ui/studio");
    const { registerStoreAppsPane, registerStoreStudioSurfaces } = await import("@matrix-os/ui/store");
    registerStoreStudioSurfaces(studioHost.host, () => <div>store tab</div>);
    const undoPane = registerStoreAppsPane(studioHost.host, { useApps: () => ({ status: "ready", items: [] }), useStoreOpen: () => true, openApp: vi.fn() });
    try {
      const { rerender } = render(<WebViewHost />);
      expect(screen.getByRole("listbox", { name: "Computers" })).toBeInTheDocument();
      act(() => { studioCommands.get("store-open")!.run(); });
      expect(await screen.findByRole("searchbox", { name: "Search apps" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Apps" })).toHaveAttribute("aria-current", "page");
      fireEvent.click(screen.getByRole("button", { name: "Studio" }));
      rerender(<QueryClientProvider client={new QueryClient()}><WebViewHost /></QueryClientProvider>);
      expect(screen.getByRole("listbox", { name: "Computers" })).toBeInTheDocument();
      expect(screen.queryByRole("searchbox", { name: "Search apps" })).toBeNull();
    } finally {
      undoPane();
    }
  });
});
