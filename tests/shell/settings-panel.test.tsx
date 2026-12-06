// @vitest-environment jsdom

import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SHELL_Z_INDEX } from "../../shell/src/lib/shell-layering.js";

const billingState = vi.hoisted(() => ({
  active: true as boolean | null,
  mobile: false,
}));

vi.mock("@/hooks/useMobileViewport", () => ({
  useMobileViewport: () => billingState.mobile,
}));

vi.mock("@clerk/nextjs", () => ({ useUser: () => ({ user: { id: "user_owner" }, isLoaded: true }) }));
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

describe("Settings panel", () => {
  beforeEach(() => {
    vi.resetModules();
    billingState.active = true;
    billingState.mobile = false;
  });

  it("opens the resolved Billing detail on Web Mobile when inactive billing overrides Appearance", async () => {
    billingState.mobile = true;
    billingState.active = false;
    const { Settings } = await import("../../shell/src/components/Settings.js");
    const { rerender } = render(<Settings open={false} onOpenChange={() => {}} />);
    rerender(<Settings open onOpenChange={() => {}} />);
    const billing = screen.getByText("Billing settings settings");
    expect(billing.closest("main")?.hidden).toBe(false);
    expect(screen.getByRole("button", { name: "Back to settings" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to settings" }));
    expect(billing.closest("main")?.hidden).toBe(true);
    expect(screen.getByRole("button", { name: "Billing" })).toBeTruthy();
  });

  it("renders the Clerk account button in the settings navigation footer", async () => {
    const { Settings } = await import("../../shell/src/components/Settings.js");

    render(<Settings open onOpenChange={() => {}} />);

    const accountRegion = screen.getByRole("region", { name: "Account" });
    await waitFor(() => expect(accountRegion.isConnected).toBe(true));
    expect(screen.getByTestId("settings-clerk-user-button").isConnected).toBe(true);
    expect(accountRegion.className).toContain("sm:mt-auto");
  });

  it("shows canonical Agents & providers and Identity & personality sections", async () => {
    const { Settings } = await import("../../shell/src/components/Settings.js");

    render(<Settings open onOpenChange={() => {}} />);

    await waitFor(() => expect(screen.getByRole("button", { name: "Agents & providers" }).isConnected).toBe(true));
    expect(screen.getByRole("button", { name: "Identity & personality" }).isConnected).toBe(true);
    expect(screen.queryByRole("button", { name: "Channels" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Skills" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Agent" })).toBeNull();
    const nav = screen.getByRole("navigation", { name: "Settings sections" });
    expect(within(nav).getAllByRole("button").map((button) => button.textContent)).toEqual([
      "Agents & providers", "Connect Apps", "Messaging", "AI usage", "Import chats", "Appearance", "Organization",
      "Identity & personality", "Billing", "System",
    ]);
    expect(screen.getByRole("button", { name: "Agents & providers" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByText("Agents and providers settings").isConnected).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Identity & personality" }));
    expect(screen.getByText("Identity and personality settings").isConnected).toBe(true);
  });

  it.each(["agent", "providers"] as const)("maps the legacy %s deep link to Agents & providers", async (legacySection) => {
    const { Settings } = await import("../../shell/src/components/Settings.js");

    render(<Settings open defaultSection={legacySection} onOpenChange={() => {}} />);

    await waitFor(() => expect(screen.getByText("Agents and providers settings").isConnected).toBe(true));
    expect(screen.getByRole("button", { name: "Agents & providers" }).getAttribute("aria-current")).toBe("page");
  });

  it("honors a Desktop deep link when Settings opens", async () => {
    const { Settings } = await import("../../shell/src/components/Settings.js");
    const { rerender } = render(
      <Settings open={false} defaultSection="appearance" onOpenChange={() => {}} />,
    );

    rerender(<Settings open defaultSection="integrations" onOpenChange={() => {}} />);

    await waitFor(() => expect(screen.getByText("Integration settings").isConnected).toBe(true));
    expect(screen.queryByText("Appearance settings")).toBeNull();
    expect(screen.getByRole("button", { name: "Connect Apps" }).getAttribute("aria-current")).toBe("page");
  });

  it("opens the real Settings integration section from the approval pill when billing is inactive", async () => {
    billingState.active = false;
    const { Settings } = await import("../../shell/src/components/Settings.js");
    const { ShellExternalMcpApprovalsPill } = await import("../../shell/src/components/ShellExternalMcpApprovalsPill.js");
    const { useSettingsNavigation } = await import("../../shell/src/hooks/useSettingsNavigation.js");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ approvals: [{
      approvalId: "11111111-1111-4111-8111-111111111111", service: "linear", tool: "create_issue",
      createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 300_000).toISOString(),
    }] })));
    function Harness() {
      const navigation = useSettingsNavigation();
      return <>
        <ShellExternalMcpApprovalsPill openSettings={navigation.openSettings} />
        <Settings open={navigation.settingsOpen} defaultSection={navigation.settingsDefaultSection}
          navigationRequestId={navigation.settingsNavigationRequestId}
          onOpenChange={navigation.setSettingsOpen} />
      </>;
    }
    try {
      render(<Harness />);
      fireEvent.click(await screen.findByRole("button", { name: "1 external MCP write waiting for approval" }));
      expect(await screen.findByText("Integration settings")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Connect Apps" }).getAttribute("aria-current")).toBe("page");
      expect(screen.queryByText("Billing settings settings")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Appearance", exact: true }));
      expect(screen.getByText("Appearance settings")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "1 external MCP write waiting for approval" }));
      expect(await screen.findByText("Integration settings")).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps an explicit provisioning billing lock when a closed panel receives an integrations link", async () => {
    billingState.active = false;
    const { Settings } = await import("../../shell/src/components/Settings.js");
    const view = render(<Settings open={false} lockedSection="billing" billingMode="provisioning" onOpenChange={() => {}} />);
    view.rerender(<Settings open defaultSection="integrations" lockedSection="billing" billingMode="provisioning" onOpenChange={() => {}} />);
    expect(await screen.findByText("Billing settings provisioning")).toBeTruthy();
    expect(screen.queryByText("Integration settings")).toBeNull();
  });

  it.each([false, true])("keeps account controls available while billing is locked for provisioning (mobile=%s)", async (mobile) => {
    billingState.mobile = mobile;
    billingState.active = false;
    const { Settings } = await import("../../shell/src/components/Settings.js");

    render(
      <Settings
        open
        onOpenChange={() => {}}
        lockedSection="billing"
        closeDisabled
        billingActiveOverride={false}
        billingMode="provisioning"
      />,
    );

    expect(screen.getByText("Billing settings provisioning")).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "Account" }).isConnected).toBe(true),
    );
    expect(screen.getByTestId("settings-clerk-user-button").isConnected).toBe(true);
  });

  it("keeps the account footer visible outside the desktop navigation scroll area", async () => {
    const { Settings } = await import("../../shell/src/components/Settings.js");

    render(<Settings open onOpenChange={() => {}} />);

    const nav = screen.getByRole("navigation", { name: "Settings sections" });
    const accountRegion = screen.getByRole("region", { name: "Account" });
    expect(nav.contains(accountRegion)).toBe(false);
    expect(nav.className).toContain("overflow-y-auto");
    expect(accountRegion.className).toContain("sticky");
    expect(accountRegion.className).toContain("sm:static");
  });

  it("lifts the Web Mobile onboarding account footer above the Guardian tip only during setup", async () => {
    billingState.mobile = true;
    const { Settings } = await import("../../shell/src/components/Settings.js");

    const { unmount } = render(
      <Settings
        open
        onOpenChange={() => {}}
        closeDisabled
        billingActiveOverride
        onboardingDefaultInstalls={{ onBuild: vi.fn(), loading: false, error: null }}
      />,
    );
    const onboardingFooter = screen.getByRole("region", { name: "Account" });
    expect(onboardingFooter.closest("main, aside")).toBeNull();
    expect(onboardingFooter.getAttribute("style")).toContain("var(--guardian-bottom-inset, 0px)");
    unmount();

    render(<Settings open onOpenChange={() => {}} closeDisabled />);
    const settingsFooter = screen.getByRole("region", { name: "Account" });
    expect(settingsFooter.closest("main, aside")).toBeNull();
    expect(settingsFooter.getAttribute("style") ?? "").not.toContain("--guardian-bottom-inset");
  });

  it("renders above fullscreen app windows while staying below hard gates and shell notifications", async () => {
    const { Settings } = await import("../../shell/src/components/Settings.js");

    render(<Settings open onOpenChange={() => {}} />);

    const settingsLayer = screen.getByLabelText("Close settings").parentElement;
    expect(settingsLayer).toBeTruthy();

    const settingsZ = Number(settingsLayer?.style.zIndex);
    expect(settingsZ).toBe(SHELL_Z_INDEX.settings);
    expect(settingsZ).toBeGreaterThan(SHELL_Z_INDEX.fullscreenExit);
    expect(settingsZ).toBeLessThan(SHELL_Z_INDEX.hardGate);
    expect(settingsZ).toBeLessThan(SHELL_Z_INDEX.notifications);
  });

  it("labels the onboarding sections for a free computer, not a VPS or a completed payment (ENG-520)", async () => {
    const { Settings } = await import("../../shell/src/components/Settings.js");

    render(
      <Settings
        open
        onOpenChange={() => {}}
        closeDisabled
        billingActiveOverride
        onboardingDefaultInstalls={{ onBuild: vi.fn(), loading: false, error: null, freePlan: true }}
      />,
    );

    expect((screen.getByRole("button", { name: "Billing Free plan" }) as HTMLButtonElement).disabled).toBe(true);
    for (const label of ["Appearance", "Connect Apps", "System"]) {
      expect(screen.getByRole("button", { name: `${label} Unavailable until your computer is ready` })).toBeTruthy();
    }
    expect(screen.queryByRole("button", { name: /VPS|Completed/ })).toBeNull();
  });

  it("renders the onboarding default installs step inside Settings with pre-VPS sections disabled", async () => {
    const onBuild = vi.fn();
    const { Settings } = await import("../../shell/src/components/Settings.js");

    render(
      <Settings
        open
        onOpenChange={() => {}}
        closeDisabled
        billingActiveOverride
        onboardingDefaultInstalls={{
          onBuild,
          loading: false,
          error: null,
          collectAcquisitionSource: true,
        }}
      />,
    );

    const shellBackdrop = screen.getByTestId("onboarding-shell-backdrop");
    expect(shellBackdrop.getAttribute("src")).toContain("wallpapers/matrix-dusk.webp");
    const defaultInstallsTab = screen.getByRole("button", { name: "Default installs" });
    expect(defaultInstallsTab.getAttribute("aria-current")).toBe("page");
    expect((screen.getByRole("button", { name: "Billing Completed" }) as HTMLButtonElement).disabled).toBe(true);
    for (const label of ["Appearance", "Connect Apps", "System"]) {
      expect((screen.getByRole("button", { name: `${label} Unavailable until your VPS is ready` }) as HTMLButtonElement).disabled).toBe(true);
    }

    fireEvent.click(screen.getByRole("radio", { name: "TikTok" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    for (const label of ["Codex", "Claude Code", "OpenCode", "Pi"]) {
      const checkbox = screen.getByRole("checkbox", { name: label });
      expect((checkbox as HTMLInputElement).checked).toBe(true);
      expect(screen.getByText(label).classList.contains("truncate")).toBe(false);
      fireEvent.click(checkbox);
    }

    fireEvent.click(screen.getByRole("button", { name: "Build VPS" }));
    expect(onBuild).toHaveBeenCalledWith([]);
    expect(screen.getByTestId("settings-clerk-user-button").isConnected).toBe(true);
  });

  it("keeps the chooser visible and disables only the build controls while provisioning", async () => {
    const { Settings } = await import("../../shell/src/components/Settings.js");

    render(
      <Settings
        open
        onOpenChange={() => {}}
        closeDisabled
        billingActiveOverride
        onboardingDefaultInstalls={{ onBuild: vi.fn(), loading: true, error: null }}
      />,
    );

    expect(screen.getByRole("heading", { name: "Default installs" }).isConnected).toBe(true);
    const buildButton = screen.getByRole("button", { name: "Build VPS" });
    expect((buildButton as HTMLButtonElement).disabled).toBe(true);
    expect(buildButton.getAttribute("aria-busy")).toBe("true");
    expect(buildButton.querySelector(".animate-spin")).toBeTruthy();
    expect(screen.queryByText(/Starting|Preparing|Loading/i)).toBeNull();
  });
});

it("pauses credit renewal immediately while closed Settings retains its exit content", async () => {
  const { Settings } = await import("../../shell/src/components/Settings.js");
  const view = render(<Settings open defaultSection="agents-providers" onOpenChange={() => {}} />);
  await waitFor(() => expect(screen.getByTestId("credit-refresh-scope").dataset.enabled).toBe("true"));
  view.rerender(<Settings open={false} defaultSection="agents-providers" onOpenChange={() => {}} />);
  expect(screen.getByTestId("credit-refresh-scope").dataset.enabled).toBe("false");
});

it("opens the shared AI usage panel from web Settings", async () => {
  const { Settings } = await import("../../shell/src/components/Settings.js");
  render(<Settings open onOpenChange={() => {}} billingActiveOverride />);
  fireEvent.click(screen.getByRole("button", { name: "AI usage" }));
  expect(await screen.findByRole("heading", { name: "AI usage" })).toBeTruthy();
  expect(screen.getByRole("button",{name:"Refresh usage"})).toBeTruthy();
  expect(screen.queryByLabelText("Choose usage files")).toBeNull();
});
