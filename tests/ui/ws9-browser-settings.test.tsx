// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserSettings, browserSettingsPage, type BrowserSettingsSource } from "../../packages/ui/src/browser-app/BrowserSettings";

/**
 * Figma 20.7 `3114:64281`: Settings · Browser has a profile per computer (cookies stay on that
 * computer), the routing rules, and where downloads are saved.
 */
function fixture(overrides: Partial<BrowserSettingsSource> = {}): BrowserSettingsSource {
  return {
    profiles: [
      { computerId: "mac", computerName: "This computer", kind: "this_mac", profile: "personal", signIns: 42, bytes: 1_200_000_000 },
      { computerId: "main", computerName: "Main computer", kind: "cloud", profile: "main", signIns: 12, bytes: 380_000_000 },
      { computerId: "staging", computerName: "kiki-staging", kind: "ssh", profile: "staging", signIns: 0 },
    ],
    preferences: { defaultRoute: "project", onRouteLost: "ask", allowStreamed: true, agentsCanDrive: true, saveDownloadsTo: "routing" },
    onManageProfile: vi.fn(),
    onChange: vi.fn(),
    ...overrides,
  };
}

afterEach(cleanup);

describe("Settings · Browser (Figma 20.7)", () => {
  it("lists a profile per computer with its sign-ins and size, each manageable", () => {
    const source = fixture();
    render(<BrowserSettings source={source} />);

    const card = screen.getByRole("region", { name: "Profiles per computer" });
    expect(card.textContent).toContain("Cookies stay on each computer · profiles isolated.");
    const row = within(card).getByRole("listitem", { name: "This computer" });
    expect(row.textContent).toContain("Profile “personal”");
    expect(row.textContent).toContain("42 sign-ins · 1.2 GB");
    expect(within(card).getByRole("listitem", { name: "kiki-staging" }).textContent).toContain("0 sign-ins");
    fireEvent.click(within(row).getByRole("button", { name: "Manage This computer profile" }));
    expect(source.onManageProfile).toHaveBeenCalledWith("mac");
  });

  it("shows the routing rules with Matrix's no-silent-switch promise", () => {
    render(<BrowserSettings source={fixture()} />);

    const routing = screen.getByRole("region", { name: "Routing" });
    expect(within(routing).getByRole("combobox", { name: "Default route for new tabs" }).textContent).toContain("Project computer");
    expect(within(routing).getByRole("combobox", { name: "When a route is lost" }).textContent).toContain("Stop and ask");
    expect(routing.textContent).toContain("Matrix never switches networks silently.");
    expect(within(routing).getByRole("switch", { name: "Allow streamed tabs" }).getAttribute("aria-checked")).toBe("true");
  });

  it("saves a switch change", () => {
    const source = fixture();
    render(<BrowserSettings source={source} />);

    fireEvent.click(screen.getByRole("switch", { name: "Agents can open and drive tabs" }));
    expect(source.onChange).toHaveBeenCalledWith({ agentsCanDrive: false });
  });

  it("says where downloads are saved", () => {
    render(<BrowserSettings source={fixture()} />);
    const downloads = screen.getByRole("region", { name: "Downloads" });
    expect(within(downloads).getByRole("combobox", { name: "Save downloads to" }).textContent).toContain("The routing computer");
  });

  it("registers as the Browser page in Workspace behind studio_v2_ws9", () => {
    const page = browserSettingsPage({ icon: () => null, load: async () => () => null });
    expect(page).toMatchObject({ id: "browser", group: "workspace", label: "Browser", flag: "studio_v2_ws9" });
  });
});
