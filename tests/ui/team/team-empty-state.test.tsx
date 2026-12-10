// @vitest-environment jsdom
// Outcome: Figma L6.2 "Team · just you" (3185:127144): a people icon in the Studio empty-state circle, the Figma copy,
// "+ Invite people" and an outlined "Copy invite link", under a small "Team · <org>" header.
// Faults detected (t1jb, stable a81d1b24eb): the "⌂" text glyph as the icon, the old longer copy, no "+" on Invite, and
// "Copy invite link" never offered because Team settings didn't wire it even with invite links on.
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createTeamClient, type TeamTransport } from "../../../packages/ui/src/team/team-client.js";
import { TeamPage } from "../../../packages/ui/src/team/TeamPage.js";
import { TeamSettingsPanel } from "../../../packages/ui/src/team/TeamSettingsPanel.js";

afterEach(cleanup);
beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.open = false; };
});

const org = "org_2team00000000000000000001";
const empty = { kind: "empty", organizationName: "Northwind", canInvite: true } as const;
const COPY = "Share boards, rabbits, and computers with your team.";

describe("L6.2 Team · just you", () => {
  it("in Studio: a people icon in the empty-state circle, the Figma copy, + Invite people and Copy invite link", () => {
    const onInvite = vi.fn();
    const onCopyInviteLink = vi.fn();
    const { container } = render(<TeamPage studio view={empty} onRetry={vi.fn()} onInvite={onInvite} onCopyInviteLink={onCopyInviteLink} />);
    expect(container.textContent).not.toContain("⌂");
    expect(container.querySelector(".st-empty-glyph svg")).not.toBeNull();
    expect(screen.getByRole("heading", { name: "Invite your team" })).toBeTruthy();
    expect(screen.getByText(COPY)).toBeTruthy();
    // Figma L6.2 header: "Team" in the title weight, the organization name greyed beside it (t1jb nit on 717782a38d).
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Team");
    expect(screen.getByText("Northwind").closest("[data-tone=muted]")).not.toBeNull();
    const invite = screen.getByRole("button", { name: "Invite people" });
    expect(invite.querySelector("svg")).not.toBeNull();
    fireEvent.click(invite);
    fireEvent.click(screen.getByRole("button", { name: "Copy invite link" }));
    expect(onInvite).toHaveBeenCalledOnce();
    expect(onCopyInviteLink).toHaveBeenCalledOnce();
  });

  it("outside Studio: the same icon and copy, no text glyph", () => {
    const { container } = render(<TeamPage view={empty} onRetry={vi.fn()} onInvite={vi.fn()} />);
    expect(container.textContent).not.toContain("⌂");
    expect(container.querySelector('[data-testid="team-empty"] svg')).not.toBeNull();
    expect(screen.getByText(COPY)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Copy invite link" })).toBeNull();
  });

  it("Team settings offers Copy invite link only with invite links on, and it opens the invite dialog's link section", async () => {
    const solo = {
      organization: { organizationId: org, name: "Northwind", memberCount: 1, membershipEpoch: 1 },
      viewerRole: "org:admin",
      members: [{ actorId: "user_rosa", displayName: "Rosa", role: "org:admin", joinedAt: "2026-12-01T00:00:00.000Z" }],
      observedAt: new Date().toISOString(),
    };
    const transport: TeamTransport = async (method, path) => {
      const bare = path.replace(/\?.*$/, "");
      if (bare.endsWith("/team")) return { status: 200, body: solo };
      if (bare.endsWith("/groups")) return { status: 200, body: { groups: [] } };
      if (bare.endsWith("/invites") && method === "GET") return { status: 200, body: { invites: [] } };
      return { status: 500, body: { error: "unhandled" } };
    };
    const off = render(<TeamSettingsPanel studio client={createTeamClient(transport)} organizationId={org} organizationName="Northwind" linksEnabled={false} />);
    await screen.findByRole("heading", { name: "Invite your team" });
    expect(screen.queryByRole("button", { name: "Copy invite link" })).toBeNull();
    off.unmount();
    render(<TeamSettingsPanel studio client={createTeamClient(transport)} organizationId={org} organizationName="Northwind" linksEnabled />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Copy invite link" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Copy invite link" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("Invite link")).toBeTruthy();
  });
});
