// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Spec 2792 LC-11 (D1), Electron Desktop. User outcome: with the Studio v2
// flags on, Electron Settings is the same shared frame as Web, with the same
// redirects; with them off it is today's sidebar. Faults caught: Electron
// drifting from Web, an old deep link landing nowhere, Installed apps listed
// where this computer cannot install.
vi.mock("../../desktop/src/renderer/src/features/settings/AgentsProvidersAdapter", () => ({
  default: () => <p>Electron agents page</p>,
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
  beforeEach(() => { vi.resetModules(); });
  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
  });

  it("renders the shared frame and its pages", { timeout: 60_000 }, async () => {
    vi.stubEnv("VITE_MATRIX_FLAGS", "all");
    const { default: SettingsView } = await import("../../desktop/src/renderer/src/features/settings/SettingsView");
    render(<SettingsView />);
    expect(await screen.findByText("Electron agents page")).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "Settings" });
    expect(within(nav).queryByRole("button", { name: "Installed apps" })).toBeNull();
    fireEvent.click(within(nav).getByRole("button", { name: "AI usage" }));
    expect(await screen.findByText("Electron usage page")).toBeTruthy();
  });

  it("closes Settings from the breadcrumb and restores the previously selected Studio tab", { timeout: 60_000 }, async () => {
    vi.stubEnv("VITE_MATRIX_FLAGS", "all");
    const { DesktopStudioRoot } = await import("../../desktop/src/renderer/src/features/studio/DesktopStudioRoot");
    const { useTabs } = await import("../../desktop/src/renderer/src/stores/tabs");
    const { activateStudioTab } = await import("../../desktop/src/renderer/src/features/studio/studio-actions");
    const { openTab } = useTabs.getState();
    useTabs.setState({ tabs: [], activeTabId: null });
    const previous = openTab({ kind: "notes", title: "Notes" });
    const settings = openTab({ kind: "settings", title: "Settings" });
    openTab({ kind: "notes", title: "Other notes", slug: "other-notes" });
    activateStudioTab(previous);
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    act(() => activateStudioTab(settings));
    const page = await screen.findByText("Electron agents page");
    const header = page.closest(".mx-settings-main")!.querySelector("header")!;
    fireEvent.click(within(header).getByRole("button", { name: "Close settings" }));
    expect(useTabs.getState().activeTabId).toBe(previous);
    expect(useTabs.getState().tabs.map((tab) => tab.id)).not.toContain(settings);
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
});
