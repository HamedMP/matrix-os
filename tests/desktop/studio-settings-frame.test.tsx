// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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

  it("keeps today's sidebar while the flags are off", async () => {
    const { default: SettingsView } = await import("../../desktop/src/renderer/src/features/settings/SettingsView");
    render(<SettingsView />);
    expect(screen.getByRole("navigation", { name: "Settings sections" })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Settings" })).toBeNull();
  });
});
