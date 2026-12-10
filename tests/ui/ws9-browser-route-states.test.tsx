// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserApp, type BrowserAppProps, type BrowserComputer } from "../../packages/ui/src/browser-app/BrowserApp";

/**
 * Figma 20.6 `3114:63688`: a routed tab never falls back to another network on its own. When its route
 * is lost, its computer is offline, or the site wants a sign-in in that computer's profile, the tab says
 * so in place of the page and offers the next step.
 */
const build: BrowserComputer = { id: "build", name: "build-server", kind: "ssh", status: "online", streamed: false };
const mac: BrowserComputer = { id: "mac", name: "This computer", kind: "this_mac", status: "online", streamed: false };

function renderTab(props: Partial<BrowserAppProps> = {}, computers: BrowserComputer[] = [build, mac]) {
  return render(
    <BrowserApp
      computers={computers}
      platform="electron"
      renderStreamed={() => null}
      renderPage={(tab) => <div data-testid="page">{tab.url}</div>}
      initialUrl="http://localhost:5173/"
      {...props}
    />,
  );
}

afterEach(cleanup);

describe("Browser route, offline and sign-in states (Figma 20.6)", () => {
  it("says the route was lost, offers Retry and This computer, and never shows the page", () => {
    const onRetryRoute = vi.fn();
    renderTab({ routeStatus: () => ({ state: "lost", since: new Date(2026, 11, 9, 17, 42).getTime() }), onRetryRoute });

    const state = screen.getByRole("status", { name: "Route to build-server lost" });
    expect(state.textContent).toContain("No automatic fallback · paused at 17:42.");
    expect(screen.queryByTestId("page")).toBeNull();
    const retry = within(state).getByRole("button", { name: "Retry" });
    expect(retry.dataset.variant).toBe("primary");
    fireEvent.click(retry);
    expect(onRetryRoute).toHaveBeenCalledWith(build);

    fireEvent.click(within(state).getByRole("button", { name: "Open via This computer" }));
    const tabs = screen.getByRole("tablist", { name: "Browser tabs" });
    expect(within(tabs).getByRole("tab", { selected: true }).textContent).toContain("via This computer");
    expect(screen.getByTestId("page").textContent).toBe("http://localhost:5173/");
  });

  it("marks the tab's via chip while its route is lost", () => {
    renderTab({ routeStatus: () => ({ state: "lost" }) });
    const tabs = screen.getByRole("tablist", { name: "Browser tabs" });
    expect(within(tabs).getByText("via build-server").closest("[data-via-chip]")?.getAttribute("data-tone")).toBe("danger");
  });

  it("keeps the page while the route reconnects", () => {
    renderTab({ routeStatus: () => ({ state: "reconnecting" }) });
    expect(screen.getByTestId("page")).toBeTruthy();
  });

  it("says the computer is offline and offers Wake computer and another route", () => {
    const onWakeComputer = vi.fn();
    // A tab already routed through build-server (a new tab would pick an online computer).
    const tabId = `bt_${"1".padStart(24, "0")}`;
    const persisted = { version: 1, tabs: [{ tabId, computerId: "build", mode: "routed", url: "http://grafana.internal/" }], activeTabId: tabId, lastComputerId: "build" };
    renderTab({ onWakeComputer, initialUrl: undefined, persistence: { load: () => persisted, save: () => {} } }, [{ ...build, status: "offline" }, mac]);

    const state = screen.getByRole("status", { name: "build-server is offline" });
    expect(state.textContent).toContain("Routed via build-server · wake or switch computer.");
    fireEvent.click(within(state).getByRole("button", { name: "Wake computer" }));
    expect(onWakeComputer).toHaveBeenCalledWith(expect.objectContaining({ id: "build" }));
    fireEvent.click(within(state).getByRole("button", { name: "Open via…" }));
    expect(within(state).getByRole("listbox", { name: "Open on" })).toBeTruthy();
  });

  it("asks for a sign-in in that computer's profile", () => {
    const onSignIn = vi.fn();
    const onManageProfile = vi.fn();
    renderTab({ signInNeeded: (tab) => tab.url.startsWith("http://localhost:5173"), onSignIn, onManageProfile });

    const state = screen.getByRole("status", { name: "Sign-in needed in build-server's profile" });
    expect(state.textContent).toContain("Sign-ins are per computer · agents ask when login needed.");
    fireEvent.click(within(state).getByRole("button", { name: "Sign in here" }));
    expect(onSignIn).toHaveBeenCalledWith(expect.objectContaining({ url: "http://localhost:5173/" }), build);
    fireEvent.click(within(state).getByRole("button", { name: "Manage profile" }));
    expect(onManageProfile).toHaveBeenCalledWith(build);
  });
});
