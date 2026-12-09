// @vitest-environment jsdom

import React from "react";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../shell/src/components/terminal/TerminalApp.js", () => ({ TerminalApp: () => <div data-testid="terminal-app" /> }));
vi.mock("../../shell/src/components/mobile/MobileShell.js", () => ({ MobileShell: () => <div data-testid="classic-mobile-shell" /> }));
vi.mock("../../shell/src/components/mobile/studio/use-web-mobile-studio-flag.js", () => ({ useWebMobileStudioFlag: () => true, useWebMobileStoreFlag: () => true }));
vi.mock("../../shell/src/lib/shell-profile.js", () => ({ useShellProfile: () => ({ name: "Hamed Example", email: "hamed@example.com", canSignOut: true }) }));
vi.mock("../../shell/src/hooks/useTheme.js", () => ({ useTheme: () => ({ mode: "dark" }) }));
vi.mock("../../shell/src/lib/shell-auth-identity.js", () => ({ useShellAuthIdentity: () => ({ isLoaded: true, userId: "user_1", sessionId: "sess_1", getToken: async () => "token" }) }));
vi.mock("../../shell/src/components/Settings.js", () => ({
  Settings: ({ open, defaultSection, onOpenChange }: { open: boolean; defaultSection?: string; onOpenChange: (open: boolean) => void }) => (
    open ? <div role="dialog" aria-label="Settings" data-section={defaultSection}><button type="button" onClick={() => onOpenChange(false)}>Close settings</button></div> : null
  ),
}));

import { MobileShellSwitch } from "../../shell/src/components/mobile/studio/MobileShellSwitch.js";
import { useMobileShellStore } from "../../shell/src/stores/mobile-shell-store.js";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function routes() {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/auth/computers")) {
      return json({ items: [{ handle: "alice", runtimeSlot: "primary", label: "Main Computer", availability: "available", kind: "customer", gatewayPath: "/vm/alice", capabilities: [] }], hasMore: false, limit: 20, selectedSlot: "primary" });
    }
    if (url.includes("/api/terminal/workspaces")) return json({ workspaces: [] });
    return json({}, 404);
  });
}

function renderMore() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MobileShellSwitch launchAppPath={null} sharedTerminalScopeId={null} onOpenCommandPalette={() => undefined} cacheScope={undefined as never} />
    </QueryClientProvider>,
  );
}

async function openSettings() {
  renderMore();
  fireEvent.click(await screen.findByRole("button", { name: /^Settings/ }));
  return screen.findByRole("heading", { name: "Settings" });
}

describe("Web Mobile More and Settings (M12.1 3233:10181, M12.2 3233:10423)", () => {
  beforeEach(() => {
    useMobileShellStore.setState({ tab: "more", selection: "all", filter: "all", openSession: null, openItem: null, classic: false, classicLaunch: null });
    vi.spyOn(globalThis, "fetch").mockImplementation(routes());
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("groups More like Native: Apps, then You with Settings", async () => {
    renderMore();
    await screen.findByRole("heading", { name: "More" });
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Apps", "You"]);
    expect(await screen.findByRole("button", { name: /^Store/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Files/ }));
    expect(useMobileShellStore.getState()).toMatchObject({ classic: true, classicLaunch: "__file-browser__" });
  });

  it("shows the profile and the Settings rows in Figma order with known values", async () => {
    await openSettings();
    const profile = screen.getByRole("button", { name: /^Hamed Example/ });
    expect(profile).toHaveTextContent("HE");
    expect(profile).toHaveTextContent("hamed@example.com");
    const rows = screen.getAllByRole("button").filter((b) => b.dataset.settingsRow);
    expect(rows.map((b) => b.dataset.settingsRow)).toEqual(["computers", "providers", "rabbits", "notifications", "appearance", "identity", "billing"]);
    expect(within(rows[0]!).getByText("1")).toBeInTheDocument();
    expect(within(rows[4]!).getByText("Dark")).toBeInTheDocument();
  });

  it("opens the shared Settings at the matching section, and returns to Settings home on close", async () => {
    await openSettings();
    fireEvent.click(screen.getByRole("button", { name: /^Billing/ }));
    expect(screen.getByRole("dialog", { name: "Settings" })).toHaveAttribute("data-section", "billing");
    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Agents and providers/ }));
    expect(screen.getByRole("dialog", { name: "Settings" })).toHaveAttribute("data-section", "agents-providers");
  });

  it("Computers lists each computer and adds one with its code; Rabbits opens the Rabbits tab", async () => {
    await openSettings();
    fireEvent.click(screen.getByRole("button", { name: /^Computers/ }));
    expect(await screen.findByRole("heading", { name: "Computers" })).toBeInTheDocument();
    expect(screen.getByText("Main computer")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Add a computer/ }));
    expect(await screen.findByRole("textbox")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Rabbits and approvals/ }));
    expect(useMobileShellStore.getState().tab).toBe("rabbits");
  });
});
