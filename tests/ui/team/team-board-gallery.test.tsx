// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { studioCommands, tabSurfaces } from "../../../packages/ui/src/studio/registry/registries.js";
import { registerTeamStudioWith } from "../../../packages/ui/src/team/studio-registration.js";
import { createTeamClient } from "../../../packages/ui/src/team/team-client.js";

afterEach(cleanup);

it("keeps sample tickets development-only and lets reviewers filter and assign them", () => {
  const commandId = "team.board.preview";
  const request = vi.fn();
  const host = { openTab: vi.fn(), openSettings: vi.fn() };
  const environment = {
    client: createTeamClient(request),
    useActiveOrganization: () => null,
    getActiveOrganization: () => null,
    useInviteLinksEnabled: () => false,
  };
  const removeProduction = registerTeamStudioWith(host, environment);
  try {
    expect(studioCommands.get(commandId)).toBeUndefined();
    expect(tabSurfaces.get("builtin:__team-board-preview__")).toBeUndefined();
  } finally { removeProduction(); }
  const removePreview = registerTeamStudioWith(host, { ...environment, developmentPreviews: true });
  try {
    const command = studioCommands.get(commandId)!;
    expect(command?.flag).toBe("studio_v2_team_org");
    command.run();
    const [tabRef] = host.openTab.mock.calls[0]!;
    const Board = tabSurfaces.get(`builtin:${tabRef.path}`)!.component;
    render(<Board tabId="sample-board" tabRef={tabRef} active />);

    expect(screen.getByText("Who is on what")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "In progress" })).getAllByRole("article")).toHaveLength(4);
    fireEvent.change(screen.getByRole("searchbox", { name: "Find a ticket" }), { target: { value: "ENG-815" } });
    expect(screen.getAllByRole("article")).toHaveLength(1);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Assign ENG-815" }), { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole("menuitem", { name: /Claude on build-server/i }));
    fireEvent.click(screen.getByRole("button", { name: "Agents" }));
    expect(screen.getByRole("article", { name: /ENG-815/ }).textContent).toContain("Claude on build-server");
    expect(request).not.toHaveBeenCalled();
  } finally { removePreview(); }
});
