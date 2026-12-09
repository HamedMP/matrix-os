// @vitest-environment jsdom

import React from "react";
import { act, cleanup, fireEvent, render, screen, waitForElementToBeRemoved, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
  AgentSection: ({ automaticCreditRefreshEnabled }: { automaticCreditRefreshEnabled: boolean }) => <div data-testid="credit-refresh-scope" data-enabled={String(automaticCreditRefreshEnabled)}>Agents and providers settings</div>,
}));
vi.mock("../../shell/src/components/settings/sections/IdentityPersonalitySection.js", () => ({
  IdentityPersonalitySection: () => <div>Identity and personality settings</div>,
}));
vi.mock("../../shell/src/components/settings/sections/ChannelsSection.js", () => ({
  ChannelsSection: () => <div>Channel settings</div>,
}));
vi.mock("../../shell/src/components/settings/sections/IntegrationsSection.js", () => ({
  IntegrationsSection: ({ showMcp = true }: { showMcp?: boolean }) => <div>Integration settings{showMcp ? " with MCP" : ""}</div>,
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
    vi.stubEnv("NEXT_PUBLIC_MATRIX_FLAGS", "all");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    cleanup();
  });

  // The first test pays the cold import of the whole Settings tree (slow on a loaded machine).
  it("lists registered pages in 18.9 groups and never the hidden sections", { timeout: 60_000 }, async () => {
    const { Settings } = await import("../../shell/src/components/Settings.js");
    render(<Settings open onOpenChange={() => {}} />);
    expect(await screen.findByText("Agents and providers settings")).toBeTruthy();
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

  it("mounts MCP once: Connect apps leaves it to the MCP page in this frame (Codex review P1)", async () => {
    const { Settings } = await import("../../shell/src/components/Settings.js");
    render(<Settings open defaultSection={"integrations" as never} onOpenChange={() => {}} />);
    expect(await screen.findByText("Integration settings")).toBeTruthy();
    expect(screen.queryByText(/with MCP/)).toBeNull();
  });

  it("switches pages from the nav", async () => {
    const { Settings } = await import("../../shell/src/components/Settings.js");
    render(<Settings open onOpenChange={() => {}} />);
    await screen.findByText("Agents and providers settings");
    fireEvent.click(screen.getByRole("button", { name: /^Account\s*\d/ }));
    fireEvent.click(screen.getByRole("button", { name: "Billing" }));
    expect(await screen.findByText("Billing settings settings")).toBeTruthy();
  });

  it("reopens the last visited Studio page and gives explicit links priority", { timeout: 60_000 }, async () => {
    const { Settings } = await import("../../shell/src/components/Settings.js");
    const { useSettingsNavigation } = await import("../../shell/src/hooks/useSettingsNavigation.js");
    function Launcher() {
      const { openSettings, toggleSettings, settingsOpen, setSettingsOpen, settingsDefaultSection, settingsNavigationRequestId } = useSettingsNavigation();
      return (
        <>
          <button type="button" onClick={() => openSettings()}>Open Settings</button>
          <button type="button" onClick={toggleSettings}>Toggle Settings</button>
          <button type="button" onClick={() => openSettings("agents-providers")}>Open provider link</button>
          <Settings open={settingsOpen} defaultSection={settingsDefaultSection}
            navigationRequestId={settingsNavigationRequestId} onOpenChange={setSettingsOpen} />
        </>
      );
    }

    render(<Launcher />);
    fireEvent.click(screen.getByRole("button", { name: "Open Settings" }));
    await screen.findByText("Agents and providers settings");
    fireEvent.click(screen.getByRole("button", { name: /^Workspace\s*\d/ }));
    fireEvent.click(screen.getByRole("button", { name: "Computers" }));
    expect(await screen.findByText("Computers settings")).toBeTruthy();

    const closed = waitForElementToBeRemoved(screen.getByText("Computers settings"), { timeout: 5000 });
    fireEvent.click(screen.getByRole("button", { name: "Toggle Settings" }));
    await closed;
    fireEvent.click(screen.getByRole("button", { name: "Toggle Settings" }));
    expect(await screen.findByText("Computers settings")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Toggle Settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Open Settings" }));
    expect(screen.getByText("Computers settings")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Open provider link" }));
    expect(await screen.findByText("Agents and providers settings")).toBeTruthy();
  });

  it.each([
    { target: "mcp", legacy: "Integration settings with MCP", studio: "MCP servers panel" },
    { target: "agents-providers", legacy: "Billing settings settings", studio: "Agents and providers settings" },
  ] as const)("keeps the explicit $target link when PostHog enables Studio after opening", async ({ target, legacy, studio }) => {
    billingState.active = false;
    const posthog = await import("@/lib/posthog-client");
    let publishLifecycle: ((enabled: boolean) => void) | undefined;
    vi.spyOn(posthog, "getShellFeatureFlagSource").mockReturnValue({
      subscribe(key, listener) {
        if (key === "studio-v2-lifecycle") publishLifecycle = listener;
        return () => undefined;
      },
    });
    const { Settings } = await import("../../shell/src/components/Settings.js");
    const onOpenChange = vi.fn();
    const { rerender } = render(<Settings open defaultSection="appearance" onOpenChange={onOpenChange} />);
    await screen.findByText("Appearance settings");

    rerender(<Settings open defaultSection={target} navigationRequestId={1} onOpenChange={onOpenChange} />);
    expect(await screen.findByText(legacy)).toBeTruthy();
    if (!publishLifecycle) throw new Error("Missing lifecycle flag subscription");
    const publish = publishLifecycle;
    act(() => publish(true));
    expect(await screen.findByText(studio)).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Settings", exact: true })).toBeTruthy();
  });

  it("survives the pages module running twice (hot reload)", async () => {
    const pages = await import("../../shell/src/components/settings/studio-settings-pages.js");
    vi.resetModules();
    const again = await import("../../shell/src/components/settings/studio-settings-pages.js");
    expect(() => { pages.ensureShellSettingsPages(); again.ensureShellSettingsPages(); }).not.toThrow();
  });

  it("keeps today's frame while the lifecycle flag is off", async () => {
    vi.stubEnv("NEXT_PUBLIC_MATRIX_FLAGS", "all,-studio_v2_lifecycle");
    const { Settings } = await import("../../shell/src/components/Settings.js");
    render(<Settings open onOpenChange={() => {}} />);
    expect(screen.getByRole("navigation", { name: "Settings sections" })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Settings" })).toBeNull();
  });
});
