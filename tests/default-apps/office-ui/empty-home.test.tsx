// @vitest-environment jsdom
/**
 * The H.5 empty home's primary action (Codex r9 P0): when the host refuses to open
 * Settings (Electron without the settings:// route), the click must say so and name
 * the manual way instead of doing nothing.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EmptyHome } from "../../../home/apps/_shared/office-ui/home/EmptyHome";
import { openIntegrationsSettings } from "../../../home/apps/_shared/office-ui/home/connect";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function renderEmpty(onClick: () => void | boolean) {
  vi.stubGlobal("React", React);
  return render(<EmptyHome icon={null} headline="Connect a calendar" description="See today." hint="Or open Settings › Connect Apps and connect Google Calendar."
    primary={{ label: "Connect a calendar", onClick }} />);
}

describe("EmptyHome primary action", () => {
  // Fault: the host refused the Settings link and the click did nothing visible.
  it("says Settings could not be opened when the host refuses the link", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const bridge = { openApp: () => { throw new Error("Invalid app launch"); } };
    renderEmpty(() => openIntegrationsSettings(bridge, "google_calendar"));
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Connect a calendar" }));
    expect(screen.getByRole("alert").textContent).toContain("Settings couldn't be opened from here");
    expect(screen.getByRole("alert").textContent).toContain("Settings › Connect Apps");
  });

  it("stays quiet when Settings opened", () => {
    const openApp = vi.fn();
    renderEmpty(() => openIntegrationsSettings({ openApp }, "google_calendar"));
    fireEvent.click(screen.getByRole("button", { name: "Connect a calendar" }));
    expect(openApp).toHaveBeenCalledWith("Settings", "settings://integrations?connect=google_calendar");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
