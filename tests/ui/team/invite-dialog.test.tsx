// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { OrganizationInvite } from "../../../packages/contracts/src/team-org.js";
import { createTeamClient, type TeamTransport } from "../../../packages/ui/src/team/team-client.js";
import { describeInvite, draftSummary, parseEmailInput } from "../../../packages/ui/src/team/invite-model.js";
import { TeamSettingsPanel } from "../../../packages/ui/src/team/TeamSettingsPanel.js";
import { registerTeamStudioWith } from "../../../packages/ui/src/team/studio-registration.js";
import { railItems, sidebarPanes, studioCommands, tabSurfaces } from "../../../packages/ui/src/studio/registry/registries.js";

afterEach(cleanup);

beforeAll(() => {
  // jsdom has no <dialog> modal API.
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.open = false; };
});

const org = "org_2team00000000000000000001";
const NOW = Date.parse("2026-12-08T02:00:00.000Z");

function emailInvite(email: string, overrides: Partial<OrganizationInvite> = {}): OrganizationInvite {
  return {
    kind: "email", inviteId: `00000000-0000-4000-8000-${String(email.length).padStart(12, "0")}`, emailAddress: email,
    role: "org:member", groupIds: [], status: "pending", createdAt: new Date(NOW - 2 * 86_400_000).toISOString(),
    expiresAt: new Date(NOW + 28 * 86_400_000).toISOString(), revision: 1, ...overrides,
  } as OrganizationInvite;
}

const roster = {
  organization: { organizationId: org, name: "Northwind", memberCount: 2, membershipEpoch: 2 },
  viewerRole: "org:admin",
  members: [
    { actorId: "user_rosa", displayName: "Rosa", role: "org:admin", joinedAt: "2026-12-01T00:00:00.000Z" },
    { actorId: "user_leo", displayName: "Leo", role: "org:member", joinedAt: "2026-12-01T00:00:00.000Z" },
  ],
  observedAt: new Date().toISOString(),
};

function server(handlers: Partial<Record<string, (body: unknown) => { status: number; body: unknown } | Promise<{ status: number; body: unknown }>>> = {}) {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  const transport: TeamTransport = async (method, path, body) => {
    calls.push({ method, path, body });
    const key = `${method} ${path.replace(/\?.*$/, "").replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ":id")}`;
    const handler = handlers[key];
    if (handler) return handler(body);
    if (key.endsWith("/team")) return { status: 200, body: roster };
    if (key.endsWith("/groups")) return { status: 200, body: { groups: [] } };
    if (key.endsWith("/invites") && method === "GET") return { status: 200, body: { invites: [] } };
    return { status: 500, body: { error: "unhandled" } };
  };
  return { transport, calls };
}

describe("invite model (L8.1, L8.2)", () => {
  it("parses pasted emails, dropping duplicates and flagging invalid ones", () => {
    expect(parseEmailInput("Leo@Example.com, nina@example.com;leo@example.com oops")).toEqual({ valid: ["leo@example.com", "nina@example.com"], invalid: ["oops"] });
  });

  it("labels the send button by count and refuses empty or oversize batches", () => {
    expect(draftSummary({ emails: ["a@x.test"], role: "org:member", groupIds: [] }, "b@x.test")).toEqual({ label: "Send 2 invites", error: null });
    expect(draftSummary({ emails: [], role: "org:member", groupIds: [] }, "").error).toBe("no_emails");
    expect(draftSummary({ emails: Array.from({ length: 11 }, (_, i) => `p${i}@x.test`), role: "org:member", groupIds: [] }, "").error).toBe("too_many");
  });

  it("describes rows with role, team, age and the right actions", () => {
    const groups = [{ groupId: "00000000-0000-4000-8000-00000000000f", name: "Finance", memberCount: 0, memberActorIds: [], revision: 1 }];
    const pending = describeInvite({ invite: emailInvite("leo@example.com", { groupIds: [groups[0]!.groupId] }) }, groups, NOW);
    expect(pending).toMatchObject({ subtitle: "Member · Finance · sent 2 days ago", badge: { label: "Pending" }, actions: ["resend", "revoke"] });
    const expired = describeInvite({ invite: emailInvite("nina@example.com", { status: "expired" }) }, groups, NOW);
    expect(expired.actions).toEqual(["resend"]);
    const undoable = describeInvite({ invite: emailInvite("x@example.com", { status: "revoked" }), undoUntil: NOW + 1_000 }, groups, NOW);
    expect(undoable.actions).toEqual(["undo"]);
    const link = describeInvite({ invite: { kind: "link", inviteId: "00000000-0000-4000-8000-000000000001", label: "Link no-7Hq2", uses: 3, maxUses: 25, waitingForApproval: 1, requireApproval: true, role: "org:member", groupIds: [], status: "pending", createdAt: new Date(NOW).toISOString(), expiresAt: new Date(NOW + 5 * 86_400_000).toISOString(), revision: 1 } }, groups, NOW);
    expect(link).toMatchObject({ title: "Link no-7Hq2", subtitle: "Member · 3 joined · 1 waiting for approval · expires in 5 days", badge: { label: "Active" }, actions: ["revoke"] });
  });
});

describe("Team settings panel: invites (spec 2789 A2)", () => {
  it("keeps pending-invite management in Organization settings while Studio Team can still invite", async () => {
    const pendingEmail = "pending@example.com";
    const invite = emailInvite(pendingEmail);
    const { transport } = server({
      [`GET /api/organizations/${org}/invites`]: () => ({ status: 200, body: { invites: [invite] } }),
    });
    const client = createTeamClient(transport);
    const team = render(<TeamSettingsPanel studio client={client} organizationId={org} organizationName="Northwind" linksEnabled={false} />);

    fireEvent.click(await screen.findByRole("button", { name: "Invite person" }));
    expect(await screen.findByRole("dialog", { name: "Invite people to Northwind" })).toBeTruthy();
    expect(screen.queryByText(pendingEmail)).toBeNull();

    team.unmount();
    render(<TeamSettingsPanel client={client} organizationId={org} organizationName="Northwind" linksEnabled={false} />);
    expect(await screen.findByText(pendingEmail)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Revoke" })).toBeTruthy();
  });

  it("shows Pending rows at once and keeps them with 'Changed elsewhere · Review' on a 409", async () => {
    let release!: (value: { status: number; body: unknown }) => void;
    const { transport } = server({ [`POST /api/organizations/${org}/invites`]: () => new Promise((resolve) => { release = resolve; }) });
    render(<TeamSettingsPanel client={createTeamClient(transport)} organizationId={org} organizationName="Northwind" linksEnabled={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "Invite person" }));
    const input = screen.getByPlaceholderText("name@example.com");
    fireEvent.change(input, { target: { value: "ava@northwind.test, leo2@northwind.test" } });
    fireEvent.click(screen.getByText("Send 2 invites"));
    await waitFor(() => expect(screen.getAllByTestId("invite-row")).toHaveLength(2));
    expect(screen.getAllByText(/Sending…/)).toHaveLength(2);
    await act(async () => release({ status: 409, body: { error: "Already invited" } }));
    await waitFor(() => expect(screen.getAllByText(/Changed elsewhere · Review/)).toHaveLength(2));
    expect(screen.getByRole("alert").textContent).toContain("Already invited");
  });

  it("revokes at once with a 5 s Undo that restores the same invite", async () => {
    const invite = emailInvite("leo@example.com");
    const { transport, calls } = server({
      [`GET /api/organizations/${org}/invites`]: () => ({ status: 200, body: { invites: [invite] } }),
      [`DELETE /api/organizations/${org}/invites/:id`]: () => ({ status: 200, body: { ok: true, revision: 2 } }),
      [`POST /api/organizations/${org}/invites/:id/undo-revoke`]: () => ({ status: 200, body: { ...invite, revision: 3 } }),
    });
    render(<TeamSettingsPanel client={createTeamClient(transport)} organizationId={org} organizationName="Northwind" linksEnabled={false} />);
    fireEvent.click(await screen.findByText("Revoke"));
    expect(screen.getByText("Revoked")).toBeTruthy();
    fireEvent.click(screen.getByText("Undo"));
    await waitFor(() => expect(screen.getByText("Pending")).toBeTruthy());
    expect(calls.find((call) => call.path.endsWith("/undo-revoke"))?.body).toEqual({ revision: 2 });
  });

  it("shows no invite section to a member (403)", async () => {
    const { transport } = server({ [`GET /api/organizations/${org}/invites`]: () => ({ status: 403, body: { error: "Forbidden" } }) });
    render(<TeamSettingsPanel client={createTeamClient(transport)} organizationId={org} organizationName="Northwind" linksEnabled={false} />);
    await screen.findByText("Rosa");
    await waitFor(() => expect(screen.queryByText("Invites")).toBeNull());
    expect(screen.queryByRole("button", { name: "Invite person" })).toBeNull();
  });

  it("never shows a server message outside the allowlist", async () => {
    const { transport } = server({ [`POST /api/organizations/${org}/invites`]: () => ({ status: 503, body: { error: "Clerk upstream responded 500 at /v1/x" } }) });
    render(<TeamSettingsPanel client={createTeamClient(transport)} organizationId={org} organizationName="Northwind" linksEnabled={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "Invite person" }));
    fireEvent.change(screen.getByPlaceholderText("name@example.com"), { target: { value: "ava@northwind.test" } });
    fireEvent.click(screen.getByText("Send 1 invite"));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Invites are unavailable right now"));
    expect(document.body.textContent).not.toContain("Clerk");
  });
});

describe("Team Studio registration (D12/D13)", () => {
  it("registers the Team rail item, pane, tab and commands behind the team flag, and opens the org's Team tab", () => {
    const host = { openTab: vi.fn(), openSettings: vi.fn() };
    const { transport } = server();
    const dispose = registerTeamStudioWith(host, {
      client: createTeamClient(transport),
      useActiveOrganization: () => ({ organizationId: org, name: "Northwind" }),
      getActiveOrganization: () => ({ organizationId: org, name: "Northwind" }),
      useInviteLinksEnabled: () => false,
    });
    try {
      expect(railItems.get("team")?.flag).toBe("studio_v2_team_org");
      expect(sidebarPanes.get("team")?.railId).toBe("team");
      expect(tabSurfaces.get("builtin:__team__")?.path).toBe("__team__");
      railItems.get("team")!.onSelect!();
      expect(host.openTab).toHaveBeenCalledWith({ kind: "builtin", computerId: "local", path: "__team__", params: { organizationId: org } }, { title: "Team" });
      studioCommands.get("team.invite")!.run();
      expect(host.openSettings).toHaveBeenCalledWith("organization");
    } finally {
      dispose();
    }
    expect(railItems.get("team")).toBeUndefined();
  });

  it("opens Team with organization guidance when the viewer has no active organization", () => {
    const host = { openTab: vi.fn(), openSettings: vi.fn() };
    const transport = vi.fn<TeamTransport>();
    const dispose = registerTeamStudioWith(host, {
      client: createTeamClient(transport), useActiveOrganization: () => null, getActiveOrganization: () => null,
      useInviteLinksEnabled: () => false,
    });
    try {
      railItems.get("team")!.onSelect!();
      studioCommands.get("team.open")!.run();
      studioCommands.get("team.invite")!.run();
      const tabRef = { kind: "builtin", computerId: "local", path: "__team__" } as const;
      expect(host.openTab.mock.calls).toEqual(Array.from({ length: 3 }, () => [tabRef, { title: "Team" }]));
      expect(host.openSettings).not.toHaveBeenCalled();
      const Surface = tabSurfaces.get("builtin:__team__")!.component;
      const Pane = sidebarPanes.get("team")!.component;
      render(<><Pane /><Surface tabId="team" tabRef={tabRef} active /></>);
      fireEvent.click(screen.getByRole("button", { name: "Overview" }));
      expect(host.openTab).toHaveBeenCalledTimes(4);
      expect(host.openTab).toHaveBeenLastCalledWith(tabRef, { title: "Team" });
      expect(host.openSettings).not.toHaveBeenCalled();
      expect(screen.getByRole("heading", { name: "No organization" })).toBeTruthy();
      expect(screen.getByText("Open an invite link to join.")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Choose organization" }));
      expect(host.openSettings.mock.calls).toEqual([["organization"]]);
      expect(transport).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });
});
