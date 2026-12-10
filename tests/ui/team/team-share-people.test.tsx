// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TeamSharePeople, type TeamSharePeopleProps } from "../../../packages/ui/src/team/TeamSharePeople.js";

import { studioCommands, tabSurfaces } from "../../../packages/ui/src/studio/registry/registries.js";
import { registerTeamStudioWith } from "../../../packages/ui/src/team/studio-registration.js";
import { createTeamClient } from "../../../packages/ui/src/team/team-client.js";

const scope = { id: "10000000-0000-4000-8000-000000000101", organizationId: "org_acme", revision: "4", name: "Web" };
const props: TeamSharePeopleProps = {
  scope,
  canManage: true,
  canStop: true,
  rows: [
    { id: "owner", revision: "1", name: "Riley Hart", role: "owner", state: "active" },
    { id: "grant-morgan", revision: "2", name: "Morgan Bell", role: "editor", state: "active", remainingRole: "viewer" },
    { id: "invite-jules", revision: "1", name: "Jules Flores", role: "viewer", state: "pending" },
  ],
  activity: [{ id: "change1", at: "2026-12-10T18:41:00.000Z", actor: "Riley Hart", action: "invited" }],
  onAction: async () => {},
};

HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
HTMLDialogElement.prototype.close ??= function () { this.open = false; };

afterEach(cleanup);

function selectAction(name: string, option: string) {
  fireEvent.keyDown(screen.getByRole("button", { name }), { key: "Enter" });
  fireEvent.click(screen.getByRole("menuitem", { name: option }));
}

describe("Studio owner access surface", () => {
  it("shows the owner, pending invitations and bounded security activity", () => {
    render(<TeamSharePeople {...props} />);
    expect(screen.getByText("Riley Hart")).toBeInTheDocument();
    expect(screen.getByText("Invitation pending")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Security activity" })).getByText("Riley Hart invited someone")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Access for Riley Hart" })).toBeNull();
  });

  it("shows remaining access before removing and submits exact revisions only on confirmation", async () => {
    const onAction = vi.fn(async () => {});
    render(<TeamSharePeople {...props} onAction={onAction} />);
    selectAction("Access for Morgan Bell", "Remove access");
    const dialog = screen.getByRole("dialog", { name: "Remove Morgan Bell’s access to Web?" });
    expect(dialog).toHaveTextContent("Morgan Bell will still have Viewer access");
    expect(onAction).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove access" }));
    expect(onAction).toHaveBeenCalledWith({ type: "remove", scopeId: scope.id, expectedScopeRevision: "4",
      entryId: "grant-morgan", expectedEntryRevision: "2" });
    await screen.findByText("Access updated.");
  });

  it("keeps Stop sharing unavailable while other owner actions remain available", () => {
    render(<TeamSharePeople {...props} canStop={false} />);
    expect(screen.queryByRole("button", { name: "Stop sharing" })).toBeNull();
    expect(screen.getByRole("button", { name: "Access for Morgan Bell" })).toBeEnabled();
  });

  it("requires fresh confirmation after the share changes and hides actions without owner authority", () => {
    const onAction = vi.fn(async () => {});
    const panel = render(<TeamSharePeople {...props} onAction={onAction} />);
    fireEvent.click(screen.getByRole("button", { name: "Stop sharing" }));
    expect(screen.getByRole("dialog", { name: "Stop sharing Web?" })).toBeInTheDocument();
    panel.rerender(<TeamSharePeople {...props} scope={{ ...scope, revision: "5" }} onAction={onAction} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onAction).not.toHaveBeenCalled();
    panel.rerender(<TeamSharePeople {...props} canManage={false} onAction={onAction} />);
    expect(screen.queryByRole("button", { name: "Stop sharing" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Access for Morgan Bell" })).toBeNull();
  });
});


it.each([
  ["team.sharing.people.preview", "__team-sharing-people-preview__", "People with access"],
  ["team.sharing.offline.preview", "__team-sharing-offline-preview__", "Riley Hart · Studio VM is offline"],
])("opens %s only in development previews and never calls the team API", (id, path, title) => {
  const request = vi.fn();
  const host = { openTab: vi.fn(), openSettings: vi.fn() };
  const environment = {
    client: createTeamClient(request), useActiveOrganization: () => null,
    getActiveOrganization: () => null, useInviteLinksEnabled: () => false,
  };
  const removeProduct = registerTeamStudioWith(host, environment);
  try {
    expect(studioCommands.get(id)).toBeUndefined();
    expect(tabSurfaces.get(`builtin:${path}`)).toBeUndefined();
  } finally { removeProduct(); }
  const removePreview = registerTeamStudioWith(host, { ...environment, developmentPreviews: true });
  try {
    const command = studioCommands.get(id);
    expect(command?.flag).toBe("studio_v2_team_sharing");
    command!.run();
    const [tabRef] = host.openTab.mock.calls[0]!;
    expect(tabRef.path).toBe(path);
    const surface = tabSurfaces.get(`builtin:${path}`)!;
    expect(surface.railId).toBe("team");
    const Preview = surface.component;
    render(<Preview tabId="sample-sharing" tabRef={tabRef} active />);
    expect(screen.getByText("Sample data · preview")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: new RegExp(title) })).toBeInTheDocument();
    if (path === "__team-sharing-offline-preview__") {
      expect(document.querySelector(".team-sharing-preview-heading .lucide-square-terminal")).toBeInTheDocument();
    }
    expect(request).not.toHaveBeenCalled();
  } finally { removePreview(); }
});
