// @vitest-environment jsdom
// Outcome: Web Studio's Apps page offers the same apps as the palette and Web Desktop, and is honest
// when the catalog fails. Faults detected: built-ins (Terminal, Files) missing from the page; a failed
// /api/apps request shown as "No apps yet" with no way to retry.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

const queryFn = vi.fn();
vi.mock("@/api/apps", () => ({ appsQueryOptions: () => ({ queryKey: ["apps-page-test"], queryFn }) }));

import { STUDIO_RAIL_ICONS, tabSurfaceMeta, tabSurfaces } from "@matrix-os/ui/studio";
import { WebAppsPage } from "../../shell/src/components/studio/WebAppsPage";
import { registerWebAppsTab, WEB_APPS_PATH, WebAppsActionsContext, WebAppsTab, WebAppsWindow } from "../../shell/src/components/studio/WebAppsTab";

afterEach(() => { cleanup(); queryFn.mockReset(); });

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><WebAppsPage onOpen={vi.fn()} onBack={vi.fn()} /></QueryClientProvider>);
}

describe("Web Studio Apps page", () => {
  it("lists built-ins next to installed apps", async () => {
    queryFn.mockResolvedValue([{ name: "Notes", path: "/files/apps/notes/index.html", slug: "notes" }]);
    renderPage();
    await waitFor(() => expect(screen.getByText("Notes")).toBeInTheDocument());
    expect(screen.getByText("Terminal")).toBeInTheDocument();
    expect(screen.getByText("Files")).toBeInTheDocument();
    // Figma 3b.8 cards: a built-in says "Built in"; an installed app makes no claim about its origin.
    expect(screen.getByRole("button", { name: /^Terminal/ })).toHaveTextContent("Built in");
    expect(screen.getByRole("button", { name: /^Notes/ })).toHaveTextContent(/^Notes$/);
  });

  it("a failed catalog says so with a retry, and built-ins stay launchable", async () => {
    queryFn.mockRejectedValueOnce(new Error("boom")).mockResolvedValue([{ name: "Notes", path: "/files/apps/notes/index.html", slug: "notes" }]);
    renderPage();
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Installed apps couldn't load"));
    expect(screen.queryByText("No apps yet")).toBeNull();
    expect(screen.getByText("Terminal")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByText("Notes")).toBeInTheDocument());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // Figma 3b.8 (integration lead QA): Apps is an ordinary Studio tab, not a full page with "Back to app".
  // Faults: the tab shows the page's Back bar; an app card or "Build an app" does nothing inside the tab.
  it("as a Studio tab it has no Back bar and opens apps and Build through Studio's actions", async () => {
    queryFn.mockResolvedValue([{ name: "Notes", path: "/files/apps/notes/index.html", slug: "notes" }]);
    const actions = { openApp: vi.fn(), build: vi.fn() };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <WebAppsActionsContext.Provider value={actions}>
          <WebAppsTab tabId="w1" tabRef={{ kind: "builtin", computerId: "computer:primary", path: WEB_APPS_PATH }} active />
        </WebAppsActionsContext.Provider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByText("Notes")).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Back to app" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Notes/ }));
    expect(actions.openApp).toHaveBeenCalledWith(expect.objectContaining({ name: "Notes", path: "apps/notes/index.html" }));
    fireEvent.click(screen.getByRole("button", { name: "Build an app" }));
    expect(actions.build).toHaveBeenCalledOnce();
  });

  // Fault: the shared `__apps__` window falling through to AppViewer (`/files/__apps__`) in Web Desktop / Web Canvas.
  it("renders the shared Apps window in Web Desktop and Canvas, opening apps through the window manager", async () => {
    await import("../../shell/src/components/studio/web-apps-builtin");
    const { builtinSurfaceFor } = await import("../../shell/src/components/desktop/ws9-builtins");
    const { useWindowManager } = await import("../../shell/src/hooks/useWindowManager");
    expect(builtinSurfaceFor(WEB_APPS_PATH)).toBe(WebAppsWindow);
    useWindowManager.setState({ windows: [], focusedWindowId: null });
    queryFn.mockResolvedValue([{ name: "Notes", path: "/files/apps/notes/index.html", slug: "notes" }]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><WebAppsWindow /></QueryClientProvider>);
    await waitFor(() => expect(screen.getByText("Notes")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /^Notes/ }));
    fireEvent.click(screen.getByRole("button", { name: "Build an app" }));
    expect(useWindowManager.getState().windows.map((w) => w.path)).toEqual(["apps/notes/index.html", "__chat__"]);
  });

  // Fault: the Apps tab without the rail's Apps icon or home rail, so the rail and sidebar don't follow it (D68).
  it("registers the Apps tab surface with the Apps rail and its icon", () => {
    registerWebAppsTab();
    const meta = tabSurfaceMeta({ kind: "builtin", computerId: "computer:primary", path: WEB_APPS_PATH });
    expect(meta).toMatchObject({ railId: "apps", icon: STUDIO_RAIL_ICONS.apps, page: false });
    expect(tabSurfaces.list().find((surface) => surface.path === WEB_APPS_PATH)?.title).toBe("Apps");
  });
});
