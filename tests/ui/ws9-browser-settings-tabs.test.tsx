// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserRunsClient } from "@matrix-os/client";
import type { BrowserPreferences } from "@matrix-os/contracts/browser-runs";
import { BrowserSettingsTabs } from "../../packages/ui/src/browser-runs/BrowserSettingsTabs";
import { browserRunsClientFor } from "../../packages/client/src/browser/runs-transport";

/**
 * Figma 84.16: Settings › Browser is a tab strip (Profiles / Routing / Agent access / Downloads) that opens on
 * Agent access (section 84's content). The other tabs read and save the owner's preferences.
 */
afterEach(cleanup);

const PREFS: BrowserPreferences = { defaultRoute: "project", onRouteLost: "ask", allowStreamed: true, agentsCanDrive: true, saveDownloadsTo: "routing", revision: 3 };
const PROFILES = [{ computerId: "computer:primary", computerName: "Main computer", kind: "cloud" as const, profile: "Agents", signIns: 2 }];

function clientWith(settings?: BrowserRunsClient["settings"]): BrowserRunsClient {
  const base = browserRunsClientFor({ call: vi.fn() } as never);
  return { ...base, settings } as BrowserRunsClient;
}

describe("BrowserSettingsTabs (84.16)", () => {
  it("opens on Agent access, in Figma's tab order", () => {
    render(<BrowserSettingsTabs client={clientWith({ get: vi.fn(async () => ({ profiles: PROFILES, preferences: PREFS })), set: vi.fn() })} agentAccess={<p>agent access content</p>} />);
    const tabs = screen.getAllByRole("tab").map((tab) => tab.textContent);
    expect(tabs).toEqual(["Profiles", "Routing", "Agent access", "Downloads"]);
    expect(screen.getByRole("tab", { name: "Agent access" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("agent access content")).toBeTruthy();
  });

  it("shows this computer's profile and saves a routing change against the revision it read", async () => {
    const set = vi.fn(async () => ({ ...PREFS, allowStreamed: false, revision: 4 }));
    const get = vi.fn(async () => ({ profiles: PROFILES, preferences: PREFS }));
    render(<BrowserSettingsTabs client={clientWith({ get, set })} agentAccess={<p>agent access content</p>} />);
    fireEvent.click(screen.getByRole("tab", { name: "Profiles" }));
    expect(await screen.findByText("2 sign-ins")).toBeTruthy();
    // No profile route yet: no dead Manage button.
    expect(screen.queryByRole("button", { name: /Manage/ })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Routing" }));
    fireEvent.click(await screen.findByRole("switch", { name: "Allow streamed tabs" }));
    await waitFor(() => expect(set).toHaveBeenCalledWith({ baseRevision: 3, allowStreamed: false }));
    await waitFor(() => expect(screen.getByRole("switch", { name: "Allow streamed tabs" }).getAttribute("aria-checked")).toBe("false"));
  });

  it("says when preferences can't be saved, and reloads the current values", async () => {
    const get = vi.fn(async () => ({ profiles: PROFILES, preferences: PREFS }));
    const set = vi.fn(async () => { throw new Error("conflict"); });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    render(<BrowserSettingsTabs client={clientWith({ get, set })} agentAccess={null} />);
    fireEvent.click(screen.getByRole("tab", { name: "Downloads" }));
    await screen.findByText("Save downloads to");
    fireEvent.click(screen.getByRole("tab", { name: "Routing" }));
    fireEvent.click(await screen.findByRole("switch", { name: "Allow streamed tabs" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("Couldn't save. Showing the current settings.");
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    warn.mockRestore();
  });

  it("without a settings source, the other tabs say Browser settings are unavailable", () => {
    render(<BrowserSettingsTabs client={clientWith(undefined)} agentAccess={<p>agent access content</p>} />);
    fireEvent.click(screen.getByRole("tab", { name: "Routing" }));
    expect(screen.getByText("Browser settings are unavailable on this computer")).toBeTruthy();
  });
});
