// @vitest-environment jsdom

import React, { useContext } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountPoolNavigationRequest } from "@matrix-os/ui/ai-accounts";

const poolConsumer = vi.hoisted(() => ({ useRequest: (): AccountPoolNavigationRequest | null => null }));

const billingState = vi.hoisted(() => ({
  active: true as boolean | null,
  mobile: false,
}));

vi.mock("@/hooks/useMobileViewport", () => ({
  useMobileViewport: () => billingState.mobile,
}));

vi.mock("@clerk/nextjs", () => ({
  useUser: () => ({ user: { id: "user_owner" }, isLoaded: true }),
  useAuth: () => ({ isLoaded: true, userId: null, sessionId: null, getToken: async () => null }),
}));
vi.mock("@/hooks/useMatrixBillingAccess", () => ({
  useMatrixBillingAccess: () => ({
    active: billingState.active,
    entitlement: null,
    accessReason: null,
  }),
}));

vi.mock("../../shell/src/components/UserButton.js", () => ({
  UserButton: () => (
    <button type="button" data-testid="settings-clerk-user-button">
      Account menu
    </button>
  ),
}));

vi.mock("../../shell/src/components/settings/sections/CustomMcpServersPanel", () => ({
  CustomMcpServersPanel: () => <p>MCP servers panel</p>,
}));
vi.mock("../../shell/src/components/settings/sections/McpStatusPanel", () => ({ McpStatusPanel: () => null }));
vi.mock("../../shell/src/components/ShellExternalMcpApprovalsPill", () => ({
  ShellExternalMcpApprovalsSection: () => null,
}));
vi.mock("../../shell/src/components/settings/sections/ComputersSection", () => ({
  ComputersSection: () => <p>Computers settings</p>,
}));
vi.mock("../../shell/src/components/settings/sections/AppearanceSection.js", () => ({
  AppearanceSection: () => <div>Appearance settings</div>,
}));
vi.mock("../../shell/src/components/settings/sections/AgentSection.js", () => ({
  AgentSection: ({ automaticCreditRefreshEnabled, studioRoutes }: { automaticCreditRefreshEnabled: boolean; studioRoutes?: boolean }) => {
    const request = poolConsumer.useRequest();
    return <div data-testid="credit-refresh-scope" data-routes={String(studioRoutes)} data-enabled={String(automaticCreditRefreshEnabled)}>
      Agents and providers settings
      {request && <button type="button" onClick={request.consume}>{request.pool} pool request</button>}
    </div>;
  },
}));
vi.mock("../../shell/src/components/settings/sections/IdentityPersonalitySection.js", () => ({
  IdentityPersonalitySection: () => <div>Identity and personality settings</div>,
}));
vi.mock("../../shell/src/components/settings/sections/ChannelsSection.js", () => ({
  ChannelsSection: () => <div>Channel settings</div>,
}));
vi.mock("../../shell/src/components/settings/sections/IntegrationsSection.js", () => ({
  IntegrationsSection: () => <div>Integration settings</div>,
}));
vi.mock("../../shell/src/components/settings/sections/SkillsSection.js", () => ({
  SkillsSection: () => <div>Skill settings</div>,
}));
vi.mock("../../shell/src/components/settings/sections/CronSection.js", () => ({
  CronSection: () => <div>Cron settings</div>,
}));
vi.mock("../../shell/src/components/settings/sections/SecuritySection.js", () => ({
  SecuritySection: () => <div>Security settings</div>,
}));
vi.mock("../../shell/src/components/settings/sections/PluginsSection.js", () => ({
  PluginsSection: () => <div>Plugin settings</div>,
}));
vi.mock("../../shell/src/components/settings/sections/SystemSection.js", () => ({
  SystemSection: () => <div>System settings</div>,
}));
vi.mock("../../shell/src/components/settings/sections/BillingSection.js", () => ({
  BillingSection: ({ mode }: { mode?: string }) => (
    <div>Billing settings {mode ?? "settings"}</div>
  ),
}));

// Spec 2792 LC-11 (D1). User outcome: with studio_v2 + studio_v2_lifecycle on,
// Web Settings is the shared Studio v2 frame, listing only registered pages and
// sending old links to the canonical page; with the flags off it is unchanged.
// Faults caught: a hidden section reappearing, an old id landing on a blank
// page, Billing listed on a self-hosted runtime, flags-off regressions.
describe("Settings panel with the Studio v2 frame", () => {
  beforeEach(() => {
    vi.resetModules();
    billingState.active = true;
    billingState.mobile = false;
    poolConsumer.useRequest = () => null;
    vi.stubEnv("NEXT_PUBLIC_MATRIX_FLAGS", "all");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    cleanup();
  });

  // The first test pays the cold import of the whole Settings tree (slow on a loaded machine).
  it("lists registered pages in 18.9 groups and never the hidden sections", { timeout: 60_000 }, async () => {
    const { Settings } = await import("../../shell/src/components/Settings.js");
    render(<Settings open onOpenChange={() => {}} />);
    expect((await screen.findByText("Agents and providers settings")).dataset.routes).toBe("true");
    const nav = screen.getByRole("navigation", { name: "Settings" });
    expect(within(nav).getByRole("button", { name: "Agents & providers" })).toBeTruthy();
    for (const hidden of ["Channels", "Skills", "Security", "Cron", "Plugins"]) {
      expect(within(nav).queryByRole("button", { name: hidden })).toBeNull();
    }
    expect(screen.queryByRole("navigation", { name: "Settings sections" })).toBeNull();
  });

  it("keeps the account menu in the frame, and a plain header on Web Mobile", async () => {
    const { Settings } = await import("../../shell/src/components/Settings.js");
    const { unmount } = render(<Settings open onOpenChange={() => {}} />);
    expect(await screen.findByTestId("settings-clerk-user-button")).toBeTruthy();
    unmount();
    billingState.mobile = true;
    const onOpenChange = vi.fn();
    render(<Settings open onOpenChange={onOpenChange} />);
    await screen.findByText("Agents and providers settings");
    expect(screen.queryByRole("button", { name: "Back to settings" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Done with settings" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("opens an old section id on its canonical page", async () => {
    const { Settings } = await import("../../shell/src/components/Settings.js");
    render(<Settings open defaultSection="providers" onOpenChange={() => {}} />);
    expect(await screen.findByText("Agents and providers settings")).toBeTruthy();
    expect(screen.getByText("Settings", { selector: "span" }).closest("header")?.textContent).toContain("Agents & providers");
  });

  it("delivers a terminal account pool request to lazy Web Settings and acknowledges it once", async () => {
    const { AccountPoolNavigationContext } = await import("@matrix-os/ui/ai-accounts");
    poolConsumer.useRequest = () => useContext(AccountPoolNavigationContext);
    const { Settings } = await import("../../shell/src/components/Settings.js");
    const { useSettingsNavigation } = await import("../../shell/src/hooks/useSettingsNavigation.js");
    function Harness() {
      const nav = useSettingsNavigation();
      return <>
        <button type="button" onClick={() => nav.openSettings("agents-providers", { pool: "pi" })}>Choose another account</button>
        <Settings open={nav.settingsOpen} defaultSection={nav.settingsDefaultSection} sectionExplicit={nav.settingsSectionExplicit}
          navigationRequestId={nav.settingsNavigationRequestId} onOpenChange={nav.setSettingsOpen}
          navigationOptions={nav.settingsOptions} consumeNavigationOptions={nav.consumeSettingsOptions} />
      </>;
    }
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Choose another account" }));
    fireEvent.click(await screen.findByRole("button", { name: "pi pool request" }));
    expect(screen.queryByRole("button", { name: "pi pool request" })).toBeNull();
  });

  it("keeps Computers reachable, under the same id as Electron, and Web's old id", async () => {
    const { Settings } = await import("../../shell/src/components/Settings.js");
    render(<Settings open defaultSection={"computers" as never} onOpenChange={() => {}} />);
    expect(await screen.findByText("Computers settings")).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "Settings" });
    expect(within(nav).getByRole("button", { name: "Computers" })).toBeTruthy();
  });

  it("opens an old mcps link on the MCP page, as on Electron (Codex P1)", async () => {
    const { Settings } = await import("../../shell/src/components/Settings.js");
    render(<Settings open defaultSection={"mcps" as never} onOpenChange={() => {}} />);
    expect(await screen.findByText("MCP servers panel")).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "Settings" });
    expect(within(nav).getByRole("button", { name: "MCP & connectors" }).getAttribute("aria-current")).toBe("page");
  });

  it("switches pages from the nav", async () => {
    const { Settings } = await import("../../shell/src/components/Settings.js");
    render(<Settings open onOpenChange={() => {}} />);
    await screen.findByText("Agents and providers settings");
    fireEvent.click(screen.getByRole("button", { name: /^Account\s*\d/ }));
    fireEvent.click(screen.getByRole("button", { name: "Billing" }));
    expect(await screen.findByText("Billing settings settings")).toBeTruthy();
  });

  it("survives the pages module running twice (hot reload)", async () => {
    const pages = await import("../../shell/src/components/settings/studio-settings-pages.js");
    vi.resetModules();
    const again = await import("../../shell/src/components/settings/studio-settings-pages.js");
    expect(() => { pages.ensureShellSettingsPages(); again.ensureShellSettingsPages(); }).not.toThrow();
  });

  // Figma 3g.1 `3048:9886` on Web Studio: Settings takes over Studio's sidebar ("Back to app" + nav) and the main
  // pane (breadcrumb + ×) instead of opening a floating window. Fault: Web Studio showed the legacy modal window.
  it("takes over Studio's sidebar and main pane when Studio gives it slots", async () => {
    const { Settings } = await import("../../shell/src/components/Settings.js");
    const sidebar = document.createElement("div");
    const main = document.createElement("div");
    document.body.append(sidebar, main);
    const onOpenChange = vi.fn();
    render(<Settings open onOpenChange={onOpenChange} studioSlots={{ sidebar, main }} />);
    expect(await within(main).findByText("Agents and providers settings")).toBeTruthy();
    expect(within(sidebar).getByRole("navigation", { name: "Settings" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Close settings" })).toBeNull();
    fireEvent.click(within(sidebar).getByRole("button", { name: /^AI\s*\d/ }));
    fireEvent.click(within(sidebar).getByRole("button", { name: "Back to app" }));
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    fireEvent.click(within(main).getByRole("button", { name: "Close Settings" }));
    expect(onOpenChange).toHaveBeenCalledTimes(2);
    sidebar.remove();
    main.remove();
  });

  it("keeps today's frame while the lifecycle flag is off", async () => {
    vi.stubEnv("NEXT_PUBLIC_MATRIX_FLAGS", "all,-studio_v2_lifecycle");
    const { Settings } = await import("../../shell/src/components/Settings.js");
    render(<Settings open onOpenChange={() => {}} />);
    expect(screen.getByRole("navigation", { name: "Settings sections" })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Settings" })).toBeNull();
  });

  it("lets a hosted Settings page return to the existing Web Studio app", { timeout: 60_000 }, async () => {
    const { registerSettingsPage } = await import("@matrix-os/ui/settings");
    const { Download } = await import("lucide-react");
    const { Settings } = await import("../../shell/src/components/Settings.js");
    const unregister = registerSettingsPage({
      id: "return-to-app-probe", label: "Import completion", group: "workspace", icon: Download,
      load: async () => ({ onReturnToApp }) => <button onClick={onReturnToApp}>Finish import</button>,
    });
    const sidebar = document.createElement("div");
    const main = document.createElement("div");
    document.body.append(sidebar, main);
    const onOpenChange = vi.fn();
    const view = render(<Settings open defaultSection={"return-to-app-probe" as never}
      studioSlots={{ sidebar, main }} onOpenChange={onOpenChange} />);
    try {
      fireEvent.click(await within(main).findByRole("button", { name: "Finish import" }));
      expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
    } finally {
      view.unmount();
      sidebar.remove();
      main.remove();
      unregister();
    }
  });
});
