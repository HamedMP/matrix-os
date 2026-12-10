// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { studioCommands, tabSurfaces } from "../../../packages/ui/src/studio/registry/registries.js";
import { registerTeamStudioWith } from "../../../packages/ui/src/team/studio-registration.js";
import { createTeamClient } from "../../../packages/ui/src/team/team-client.js";

afterEach(cleanup);

it("opens the development analytics preview and filters the usage and adoption to a team", () => {
  const commandId = "team.analytics.preview";
  const request = vi.fn();
  const host = { openTab: vi.fn(), openSettings: vi.fn() };
  const environment = {
    developmentPreviews: false,
    client: createTeamClient(request),
    useActiveOrganization: () => null,
    getActiveOrganization: () => null,
    useInviteLinksEnabled: () => false,
  };
  const removeProduction = registerTeamStudioWith(host, environment);
  try {
    expect(studioCommands.get(commandId)).toBeUndefined();
    expect(tabSurfaces.get("builtin:__team-analytics-preview__")).toBeUndefined();
  } finally { removeProduction(); }
  const removePreview = registerTeamStudioWith(host, { ...environment, developmentPreviews: true });
  try {
    const command = studioCommands.get(commandId);
    expect(command?.flag).toBe("studio_v2_team_org");
    command!.run();
    const [tabRef] = host.openTab.mock.calls[0]!;
    const surface = tabSurfaces.get(`builtin:${tabRef.path}`)!;
    expect(surface.railId).toBe("team");
    const Analytics = surface.component;
    render(<Analytics tabId="sample-analytics" tabRef={tabRef} active />);
    expect(screen.getByText("Sample data · preview")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Org analytics · Example Studio" })).toBeTruthy();
    const delegates = within(screen.getByRole("region", { name: "Top people by delegated tasks" }));
    expect(delegates.getAllByRole("listitem")).toHaveLength(3);
    for (const name of ["Riley Hart", "Morgan Bell", "Jordan Lee"]) {
      expect(delegates.getByText(name)).toBeTruthy();
    }
    for (const value of ["1,240 h", "3,812", "186", "$0.84", "19×"]) {
      expect(screen.getByText(value)).toBeTruthy();
    }
    const adoption = within(screen.getByRole("region", { name: "Adoption by team" }));
    expect(adoption.getAllByRole("progressbar")).toHaveLength(4);
    fireEvent.pointerDown(screen.getByRole("button", { name: "All teams" }), { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Operations" }));
    expect(screen.getByText("260 h")).toBeTruthy();
    expect(adoption.getAllByRole("progressbar")).toHaveLength(1);
    expect(adoption.getByRole<HTMLProgressElement>("progressbar", { name: "Operations weekly active" }).value).toBe(71);
    expect(request).not.toHaveBeenCalled();
  } finally { removePreview(); }
});
