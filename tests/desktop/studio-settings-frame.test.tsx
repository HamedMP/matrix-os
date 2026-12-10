// @vitest-environment jsdom
import React, { useContext } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountPoolNavigationRequest } from "@matrix-os/ui/ai-accounts";

const poolConsumer = vi.hoisted(() => ({ useRequest: (): AccountPoolNavigationRequest | null => null }));

// Spec 2792 LC-11 (D1), Electron Desktop. User outcome: with the Studio v2
// flags on, Electron Settings is the same shared frame as Web, with the same
// redirects; with them off it is today's sidebar. Faults caught: Electron
// drifting from Web, an old deep link landing nowhere, Installed apps listed
// where this computer cannot install.
vi.mock("../../desktop/src/renderer/src/features/settings/AgentsProvidersAdapter", () => ({
  default: ({ studioRoutes }: { studioRoutes?: boolean }) => {
    const request = poolConsumer.useRequest();
    return <><p data-routes={String(studioRoutes)}>Electron agents page</p>
      {request && <button type="button" onClick={request.consume}>{request.pool} pool request</button>}
    </>;
  },
}));
vi.mock("../../desktop/src/renderer/src/features/settings/sections/AiUsageStudioPage", () => ({
  default: () => <p>Electron usage page</p>,
}));
vi.mock("../../desktop/src/renderer/src/features/settings/sections/AiUsageSection", () => ({
  default: () => <p>Electron usage page</p>,
}));
vi.mock("../../desktop/src/renderer/src/features/installed-apps/installed-apps", () => ({
  useInstalledApps: () => ({ available: false }),
}));

describe("Electron Settings with the Studio v2 frame", () => {
  beforeEach(() => { vi.resetModules(); poolConsumer.useRequest = () => null; });
  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
  });

  it("renders the shared frame and its pages", { timeout: 60_000 }, async () => {
    vi.stubEnv("VITE_MATRIX_FLAGS", "all");
    const { default: SettingsView } = await import("../../desktop/src/renderer/src/features/settings/SettingsView");
    render(<SettingsView />);
    expect((await screen.findByText("Electron agents page")).dataset.routes).toBe("true");
    const nav = screen.getByRole("navigation", { name: "Settings" });
    expect(within(nav).queryByRole("button", { name: "Installed apps" })).toBeNull();
    // Paid-beta scope (lead): Skills isn't a Settings page on either host.
    expect(within(nav).queryByRole("button", { name: "Skills" })).toBeNull();
    fireEvent.click(within(nav).getByRole("button", { name: "AI usage" }));
    expect(await screen.findByText("Electron usage page")).toBeTruthy();
  });

  it("delivers a terminal account pool request through the Electron Studio host", { timeout: 60_000 }, async () => {
    vi.stubEnv("VITE_MATRIX_FLAGS", "all");
    const { AccountPoolNavigationContext } = await import("@matrix-os/ui/ai-accounts");
    poolConsumer.useRequest = () => useContext(AccountPoolNavigationContext);
    const { default: SettingsView } = await import("../../desktop/src/renderer/src/features/settings/SettingsView");
    const { bindDesktopStudioHost } = await import("../../desktop/src/renderer/src/features/studio/desktop-studio-host");
    const { useTabs } = await import("../../desktop/src/renderer/src/stores/tabs");
    const { openSettings } = await import("@matrix-os/ui/studio");
    const unbind = bindDesktopStudioHost();
    function Harness() {
      const settingsOpen = useTabs(state => state.tabs.some(tab => tab.kind === "settings"));
      return <>
        <button type="button" onClick={() => openSettings("agents-providers", { pool: "codex" })}>Choose another account</button>
        {settingsOpen && <SettingsView />}
      </>;
    }
    try {
      render(<Harness />);
      fireEvent.click(screen.getByRole("button", { name: "Choose another account" }));
      fireEvent.click(await screen.findByRole("button", { name: "codex pool request" }));
      expect(screen.queryByRole("button", { name: "codex pool request" })).toBeNull();
    } finally {
      unbind();
    }
  });

  it("renders the shared nav in the host sidebar and the page in the controlled pane", { timeout: 60_000 }, async () => {
    vi.stubEnv("VITE_MATRIX_FLAGS", "all");
    const view = await import("../../desktop/src/renderer/src/features/settings/SettingsView");
    const onSectionChange = vi.fn();
    render(<><view.SettingsSidebar section={"agents-providers" as never} onSectionChange={onSectionChange} /><view.default section={"usage" as never} /></>);
    expect(await screen.findByText("Electron usage page")).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "Settings" });
    fireEvent.click(within(nav).getByRole("button", { name: "Agents & providers" }));
    expect(onSectionChange).toHaveBeenCalledWith("agents-providers");
    expect(screen.queryByRole("navigation", { name: "Settings sections" })).toBeNull();
    expect(view.isSettingsSectionId("ai-usage")).toBe(true);
  });

  it("bounds the shared nav to the sidebar so long groups scroll", { timeout: 60_000 }, async () => {
    vi.stubEnv("VITE_MATRIX_FLAGS", "all");
    const view = await import("../../desktop/src/renderer/src/features/settings/SettingsView");
    render(<view.SettingsSidebar section={"usage" as never} onSectionChange={() => undefined} />);
    const scroller = screen.getByTestId("settings-sidebar-scroll");
    expect(scroller.className).toContain("h-full");
    expect(scroller.className).toContain("overflow-y-auto");
    expect(within(scroller).getByRole("navigation", { name: "Settings" })).toBeTruthy();
  });

  it("shows the matching page after a rollback for ids picked in the shared frame", { timeout: 60_000 }, async () => {
    const view = await import("../../desktop/src/renderer/src/features/settings/SettingsView");
    expect(view.legacySettingsSectionId("usage")).toBe("ai-usage");
    expect(view.legacySettingsSectionId("integrations")).toBe("services");
    expect(view.legacySettingsSectionId("mcp")).toBe("mcps");
    expect(view.legacySettingsSectionId("no-such-page")).toBe("agents-providers");
    render(<><view.SettingsSidebar section={"usage" as never} onSectionChange={() => undefined} /><view.default section={"usage" as never} /></>);
    expect(await screen.findByText("Electron usage page")).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "Settings sections" });
    expect(within(nav).getByRole("button", { name: "AI usage" }).getAttribute("aria-current")).toBe("page");
  });

  it("keeps today's sidebar while the flags are off", async () => {
    const { default: SettingsView } = await import("../../desktop/src/renderer/src/features/settings/SettingsView");
    render(<SettingsView />);
    expect(screen.getByRole("navigation", { name: "Settings sections" })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Settings" })).toBeNull();
  });

  it("lets a hosted Settings page use the Electron Studio return callback", { timeout: 60_000 }, async () => {
    vi.stubEnv("VITE_MATRIX_FLAGS", "all");
    const { registerSettingsPage } = await import("@matrix-os/ui/settings");
    const { Download } = await import("lucide-react");
    const { default: SettingsView } = await import("../../desktop/src/renderer/src/features/settings/SettingsView");
    const unregister = registerSettingsPage({
      id: "return-to-app-probe", label: "Import completion", group: "workspace", icon: Download,
      load: async () => ({ onReturnToApp }) => <button onClick={onReturnToApp}>Finish import</button>,
    });
    const onClose = vi.fn();
    const view = render(<SettingsView section={"return-to-app-probe" as never} onClose={onClose} />);
    try {
      fireEvent.click(await screen.findByRole("button", { name: "Finish import" }));
      expect(onClose).toHaveBeenCalledOnce();
    } finally {
      view.unmount();
      unregister();
    }
  });
});
