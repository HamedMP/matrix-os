// @vitest-environment jsdom

import React from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OrganizationMcpVisibilityNotice } from "@matrix-os/ui";
import { DropdownMenu as DropdownMenuPrimitive } from "radix-ui";
import type {
  OrganizationManagementInvitation,
  OrganizationManagementMember,
  OrganizationManagementSummary,
} from "@matrix-os/contracts";

const clerkState = vi.hoisted(() => ({
  userId: "user_nima" as string | null,
  organization: { id: "org_northwind" } as { id: string } | null,
  setActive: vi.fn(async (_input: { organization: string | null }) => undefined),
}));
const apiState = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn(), release: vi.fn() }));

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ userId: clerkState.userId }),
  useOrganization: () => ({ organization: clerkState.organization }),
  useOrganizationList: () => ({ isLoaded: true, setActive: clerkState.setActive }),
}));
vi.mock("@/hooks/useBrowserOrigin", () => ({ useBrowserOrigin: () => "https://app.matrix-os.com" }));
vi.mock("@/lib/collaboration", () => ({
  createShellCollaborationApi: () => ({ get: apiState.get, post: apiState.post, patch: apiState.patch, delete: apiState.delete }),
  releaseShellCollaborationApi: apiState.release,
}));

import {
  OrganizationSwitcher,
  OrganizationSwitcherView,
} from "../../shell/src/components/organization/OrganizationSwitcher";
import OrganizationSection, {
  OrganizationSectionView,
} from "../../shell/src/components/settings/sections/OrganizationSection";
import { InviteMembersDialog } from "../../shell/src/components/organization/OrganizationDialogs";
import { readOrganizationSelection } from "../../shell/src/lib/organization-selection";
import { useTeamActiveOrganization } from "../../shell/src/components/organization/team-studio";

const northwind: OrganizationManagementSummary = {
  organizationId: "org_northwind",
  name: "Northwind",
  slug: "northwind",
  role: "org:admin",
  memberCount: 4,
  aiSubmission: "members",
  membershipEpoch: 3,
};
const acme: OrganizationManagementSummary = {
  ...northwind,
  organizationId: "org_acme",
  name: "Acme Studio",
  slug: "acme-studio",
  role: "org:member",
  memberCount: 8,
};
const members: OrganizationManagementMember[] = [
  { actorId: "user_nima", displayName: "Nima Boscarino", emailAddress: "nima@example.com", role: "org:admin", joinedAt: "2026-10-01T10:00:00.000Z" },
  { actorId: "user_ava", displayName: "Ava Chen", emailAddress: "ava@example.com", role: "org:member", joinedAt: "2026-10-02T10:00:00.000Z" },
];
const invitations: OrganizationManagementInvitation[] = [{
  invitationId: "orginv_pending",
  emailAddress: "sam@example.com",
  role: "org:member",
  createdAt: "2026-10-03T10:00:00.000Z",
  expiresAt: "2026-10-10T10:00:00.000Z",
}];

beforeEach(() => {
  window.localStorage.clear();
  clerkState.userId = "user_nima";
  clerkState.organization = { id: "org_northwind" };
  clerkState.setActive.mockReset();
  clerkState.setActive.mockResolvedValue(undefined);
  apiState.get.mockReset();
  apiState.post.mockReset();
  apiState.patch.mockReset();
  apiState.delete.mockReset();
  apiState.release.mockReset();
});
afterEach(cleanup);

function renderSwitcher(organization: OrganizationManagementSummary = northwind) {
  const onSelect = vi.fn();
  const onOpenSettings = vi.fn();
  const onOpenInvite = vi.fn();
  render(
    <DropdownMenuPrimitive.Root defaultOpen>
      <OrganizationSwitcherView
        organizations={[organization, acme]}
        organizationId={organization.organizationId}
        onSelect={onSelect}
        onOpenSettings={onOpenSettings}
        onOpenInvite={onOpenInvite}
      />
    </DropdownMenuPrimitive.Root>,
  );
  return { onSelect, onOpenSettings, onOpenInvite };
}

describe("web organization switcher", () => {
  it("shows admin actions and all workspace choices", () => {
    const { onOpenInvite } = renderSwitcher();

    expect(screen.getByText("4 members")).toBeTruthy();
    expect(screen.getByRole("menuitemradio", { name: /Personal/ })).toBeTruthy();
    expect(screen.getByRole("menuitemradio", { name: /Acme Studio/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "Invite members" }));
    expect(onOpenInvite).toHaveBeenCalledWith(northwind);

    cleanup();
    const { onOpenSettings } = renderSwitcher();
    fireEvent.click(screen.getByRole("menuitem", { name: "Organization settings" }));
    expect(onOpenSettings).toHaveBeenCalledWith(northwind.organizationId);
  });

  it("lets members open the read-only organization page from the member count", () => {
    const memberOrganization = { ...northwind, role: "org:member" as const };
    const { onOpenSettings } = renderSwitcher(memberOrganization);

    expect(screen.queryByRole("menuitem", { name: "Invite members" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Organization settings" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "View 4 members" }));
    expect(onOpenSettings).toHaveBeenCalledWith(memberOrganization.organizationId);
  });

  it("activates and remembers the personal workspace", async () => {
    apiState.get.mockResolvedValue({ complete: true, organizations: [northwind, acme] });
    render(<OrganizationSwitcher onOpenSettings={() => undefined} />);

    const trigger = await screen.findByRole("button", { name: /Switch organization/ });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /Personal/ }));

    expect(clerkState.setActive).toHaveBeenCalledWith({ organization: null });
    expect(readOrganizationSelection("user_nima")).toBe("personal");
  });

  it("rolls back a remembered selection when Clerk rejects the switch", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    clerkState.setActive.mockRejectedValue(new TypeError("network"));
    apiState.get.mockResolvedValue({ complete: true, organizations: [northwind, acme] });
    render(<OrganizationSwitcher onOpenSettings={() => undefined} />);

    const trigger = await screen.findByRole("button", { name: /Switch organization/ });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /Personal/ }));

    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(readOrganizationSelection("user_nima")).toBeNull();
  });
});

describe("web organization settings", () => {
  it("renders the admin directory and pending invitations", () => {
    render(<OrganizationSectionView organization={{ ...northwind, name: "Matrix (dev)" }} currentActorId="user_nima" members={members} invitations={invitations} onOpenInvite={() => undefined} />);

    expect(screen.queryByRole("heading", { name: "Organization" })).toBeNull();
    expect(screen.getByText("MD")).toBeTruthy();
    expect(screen.getByText("4 members · shared rabbits and apps")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Sharing" })).toBeTruthy();
    expect(screen.getByText("Not available yet")).toBeTruthy();
    expect(screen.getByRole("button", { name: "About organization sharing policies" })).toBeTruthy();
    expect(screen.getByText("Members can see shared rabbits")).toBeTruthy();
    expect(screen.getByText("Members can start agents on shared computers")).toBeTruthy();
    expect(screen.getByText(/Nima Boscarino/)).toBeTruthy();
    expect(screen.getByText("sam@example.com")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Invite members" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Change logo" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Rename" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete organization" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Role for Nima Boscarino" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Actions for Nima Boscarino" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Resend invitation to sam@example.com" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Revoke invitation for sam@example.com" })).toBeTruthy();
    expect(screen.queryByText("Owner")).toBeNull();
  });

  it("renders a member-safe view and leave confirmation", () => {
    render(<OrganizationSectionView organization={{ ...northwind, role: "org:member" }} currentActorId="user_ava" members={members} invitations={[]} onOpenInvite={() => undefined} />);

    expect(screen.getByRole("heading", { name: "Northwind" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Invite members" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Change logo" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete organization" })).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Leave Northwind" }));
    expect(screen.getByRole("alertdialog", { name: "Leave Northwind?" })).toBeTruthy();
    expect(screen.getByText(/lose access to everything shared with you in Northwind/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Leave", exact: true })).toBeTruthy();
  });

  it("guards the final admin", () => {
    render(<OrganizationSectionView organization={{ ...northwind, memberCount: 2 }} currentActorId="user_nima" members={members} invitations={[]} onOpenInvite={() => undefined} />);

    expect(screen.getByText(/only Admin/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Make someone Admin" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Leave organization" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Delete organization" })).toBeTruthy();
  });

  it("matches the multi-email invitation form and exposes only Clerk roles", () => {
    const onSubmit = vi.fn();
    render(<InviteMembersDialog organization={northwind} open onOpenChange={() => undefined} onSubmit={onSubmit} />);

    const emailInput = screen.getByRole("textbox", { name: "Emails" });
    fireEvent.change(emailInput, { target: { value: "sam@example.com" } });
    fireEvent.keyDown(emailInput, { key: "Enter" });
    fireEvent.change(emailInput, { target: { value: "lee@example.com" } });
    fireEvent.keyDown(emailInput, { key: "," });
    expect(screen.getByText("sam@example.com")).toBeTruthy();
    expect(screen.getByText("lee@example.com")).toBeTruthy();
    expect((screen.getByRole("combobox", { name: "Role" }) as HTMLSelectElement).value).toBe("org:member");
    expect(screen.queryByRole("option", { name: "Owner" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Send invites" }));
    expect(onSubmit).toHaveBeenCalledWith({ emailAddresses: ["sam@example.com", "lee@example.com"], role: "org:member" });
  });

  it("wires the active organization to platform directory reads", async () => {
    apiState.get.mockImplementation(async (path: string) => {
      if (path === "/api/organizations") return { complete: true, organizations: [northwind] };
      if (path === "/api/organizations/org_northwind/members") return { members: [members[0]], nextCursor: "next-page" };
      if (path === "/api/organizations/org_northwind/members?cursor=next-page") return { members: [members[1]] };
      if (path === "/api/organizations/org_northwind/invitations") return { invitations };
      throw new Error(`Unexpected path: ${path}`);
    });

    render(<OrganizationSection />);

    expect(await screen.findByText(/Nima Boscarino/)).toBeTruthy();
    expect(apiState.get).toHaveBeenCalledWith("/api/organizations/org_northwind/members");
    expect(apiState.get).toHaveBeenCalledWith("/api/organizations/org_northwind/members?cursor=next-page");
    expect(apiState.get).toHaveBeenCalledWith("/api/organizations/org_northwind/invitations");
  });

  it("renders members while invitations are pending and retries an invitation failure in place", async () => {
    let rejectInvitations!: (error: Error) => void;
    let recovered = false;
    apiState.get.mockImplementation(async (path: string) => {
      if (path === "/api/organizations") return { complete: true, organizations: [northwind] };
      if (path.endsWith("/members")) return { members };
      if (path.endsWith("/invitations")) return recovered ? { invitations } : new Promise((_, reject) => { rejectInvitations = reject; });
      throw new Error("Unexpected route");
    });
    render(<OrganizationSection />);
    expect(await screen.findByText("nima@example.com")).toBeTruthy();
    await act(async () => rejectInvitations(new Error("Service unavailable")));
    expect(await screen.findByText("Invitations couldn’t be loaded.")).toBeTruthy();
    recovered = true;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.getByText("nima@example.com")).toBeTruthy();
    expect(await screen.findByText("sam@example.com")).toBeTruthy();
    expect(apiState.get.mock.calls.filter(([path]) => path.endsWith("/members"))).toHaveLength(1);
  });

  it("keeps the directory visible when invitations time out and ignores their late reply after retry", async () => {
    vi.useFakeTimers();
    let finish!: (value: unknown) => void;
    let retrying = false;
    apiState.get.mockImplementation(async (path: string) => {
      if (path === "/api/organizations") return { complete: true, organizations: [northwind] };
      if (path.endsWith("/members")) return { members };
      return retrying ? { invitations } : new Promise((resolve) => { finish = resolve; });
    });
    try {
      await act(async () => { render(<OrganizationSection />); });
      expect(screen.getByText("nima@example.com")).toBeTruthy();
      await act(async () => vi.advanceTimersByTimeAsync(10_001));
      expect(screen.getByText("Invitations couldn’t be loaded.")).toBeTruthy();
      retrying = true;
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Retry" })); });
      await act(async () => finish({ invitations: [] }));
      expect(screen.getByText("sam@example.com")).toBeTruthy();
    } finally { vi.useRealTimers(); }
  });

  it("shows a retry after the identity deadline and recovers when the account arrives", async () => {
    vi.useFakeTimers();
    clerkState.userId = null;
    try {
      render(<OrganizationSection />);
      await act(async () => vi.advanceTimersByTimeAsync(10_001));
      const retry = screen.getByRole("button", { name: "Retry" });
      expect(apiState.get).not.toHaveBeenCalled();
      clerkState.userId = "user_nima";
      apiState.get.mockImplementation(async (path: string) => path === "/api/organizations"
        ? { complete: true, organizations: [northwind] } : path.endsWith("/members") ? { members } : { invitations });
      await act(async () => { fireEvent.click(retry); });
      expect(screen.getByText("nima@example.com")).toBeTruthy();
    } finally { vi.useRealTimers(); }
  });

  it("keeps a partial preview directory out of Team and Settings until retry provides a complete list", async () => {
    clerkState.userId = null;
    clerkState.organization = null;
    document.documentElement.dataset.matrixDevOwnerInventory = "1";
    let complete = false;
    try {
      apiState.get.mockImplementation(async (path: string) => path === "/api/organizations"
        ? { complete, organizations: [northwind] } : path.endsWith("/members") ? { members } : { invitations: [] });
      render(<OrganizationSection />);
      const team = renderHook(() => useTeamActiveOrganization());
      await waitFor(() => expect(apiState.release.mock.calls.length).toBeGreaterThanOrEqual(2));
      expect(team.result.current).toBeNull();
      expect(apiState.get.mock.calls.every(([path]) => path === "/api/organizations")).toBe(true);
      complete = true;
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      expect(await screen.findByText("nima@example.com")).toBeTruthy();
      await waitFor(() => expect(team.result.current?.organizationId).toBe(northwind.organizationId));
    } finally { delete document.documentElement.dataset.matrixDevOwnerInventory; }
  });

  it("keeps the Settings preview selection when Team is already open and when it reopens", async () => {
    clerkState.userId = null;
    clerkState.organization = null;
    document.documentElement.dataset.matrixDevOwnerInventory = "1";
    try {
      apiState.get.mockImplementation(async (path: string) => path === "/api/organizations"
        ? { complete: true, organizations: [northwind, acme] } : path.endsWith("/members") ? { members } : { invitations: [] });
      const settings = render(<OrganizationSection />);
      const team = renderHook(() => useTeamActiveOrganization());
      await waitFor(() => expect(team.result.current?.organizationId).toBe(northwind.organizationId));
      expect(await screen.findByRole("heading", { name: northwind.name })).toBeTruthy();
      fireEvent.click(await screen.findByRole("button", { name: acme.name }));
      await waitFor(() => expect(team.result.current?.organizationId).toBe(acme.organizationId));
      expect(screen.getByRole("heading", { name: acme.name })).toBeTruthy();
      settings.unmount();
      team.unmount();
      const reopened = renderHook(() => useTeamActiveOrganization());
      await waitFor(() => expect(reopened.result.current?.organizationId).toBe(acme.organizationId));
      reopened.unmount();
      apiState.get.mockResolvedValue({ complete: true, organizations: [northwind] });
      const afterAccessLoss = renderHook(() => useTeamActiveOrganization());
      await waitFor(() => expect(afterAccessLoss.result.current?.organizationId).toBe(northwind.organizationId));
      expect(clerkState.setActive).not.toHaveBeenCalled();
    } finally { delete document.documentElement.dataset.matrixDevOwnerInventory; }
  });

  it("reads the local door’s organization without Clerk and offers no management actions", async () => {
    clerkState.userId = null;
    clerkState.organization = null;
    document.documentElement.dataset.matrixDevOwnerInventory = "1";
    try {
      apiState.get.mockImplementation(async (path: string) => path === "/api/organizations"
        ? { complete: true, organizations: [northwind] } : path.endsWith("/members") ? { members } : { invitations: [] });
      render(<OrganizationSection />);
      expect(await screen.findByText("nima@example.com")).toBeTruthy();
      expect(screen.queryByRole("button", { name: /Rename|Invite members|Leave organization|Delete organization/ })).toBeNull();
      expect(clerkState.setActive).not.toHaveBeenCalled();
    } finally { delete document.documentElement.dataset.matrixDevOwnerInventory; }
  });

  it("excludes member and invitation addresses from analytics capture on the page and in the invite dialog", async () => {
    apiState.get.mockImplementation(async (path: string) => path === "/api/organizations"
      ? { complete: true, organizations: [northwind] } : path.endsWith("/members") ? { members } : { invitations });
    render(<OrganizationSection />);
    expect((await screen.findByText("nima@example.com")).closest(".ph-no-capture")).toBeTruthy();
    expect((await screen.findByText("sam@example.com")).closest(".ph-no-capture")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Invite members" }));
    expect((await screen.findByRole("dialog")).closest(".ph-no-capture")).toBeTruthy();
  });

  it("wires rename and member removal to the organization mutation API", async () => {
    apiState.get.mockImplementation(async (path: string) => {
      if (path === "/api/organizations") return { complete: true, organizations: [northwind] };
      if (path === "/api/organizations/org_northwind/members") return { members };
      if (path === "/api/organizations/org_northwind/invitations") return { invitations: [] };
      throw new Error(`Unexpected path: ${path}`);
    });
    apiState.patch.mockResolvedValue({ ok: true });
    apiState.delete.mockResolvedValue({ ok: true });

    render(<OrganizationSection />);
    await screen.findByText(/Nima Boscarino/);
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Organization name" }), { target: { value: "Northwind Labs" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(apiState.patch).toHaveBeenCalledWith("/api/organizations/org_northwind", { name: "Northwind Labs" }));

    await screen.findByText(/Ava Chen/);
    fireEvent.click(screen.getByRole("button", { name: "Actions for Ava Chen" }));
    expect(screen.getByRole("alertdialog", { name: "Remove Ava Chen?" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove member" }));
    await waitFor(() => expect(apiState.delete).toHaveBeenCalledWith("/api/organizations/org_northwind/members/user_ava"));
  });

  it("wires every remaining admin control to the organization mutation API", async () => {
    apiState.get.mockImplementation(async (path: string) => {
      if (path === "/api/organizations") return { complete: true, organizations: [northwind] };
      if (path === "/api/organizations/org_northwind/members") return { members };
      if (path === "/api/organizations/org_northwind/invitations") return { invitations };
      throw new Error(`Unexpected path: ${path}`);
    });
    apiState.post.mockResolvedValue({ ok: true });
    apiState.patch.mockResolvedValue({ ok: true });
    apiState.delete.mockResolvedValue({ ok: true });

    render(<OrganizationSection />);
    await screen.findByText(/Nima Boscarino/);

    fireEvent.change(screen.getByRole("combobox", { name: "Role for Ava Chen" }), { target: { value: "org:admin" } });
    await waitFor(() => expect(apiState.patch).toHaveBeenCalledWith("/api/organizations/org_northwind/members/user_ava", { role: "org:admin" }));

    fireEvent.click(screen.getByRole("button", { name: "Resend invitation to sam@example.com" }));
    await waitFor(() => expect(apiState.post).toHaveBeenCalledWith("/api/organizations/org_northwind/invitations/orginv_pending/resend", {}));
    fireEvent.click(screen.getByRole("button", { name: "Revoke invitation for sam@example.com" }));
    await waitFor(() => expect(apiState.delete).toHaveBeenCalledWith("/api/organizations/org_northwind/invitations/orginv_pending"));

    const logo = new File(["logo"], "logo.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Organization logo file"), { target: { files: [logo] } });
    await waitFor(() => expect(apiState.patch).toHaveBeenCalledWith("/api/organizations/org_northwind/logo", expect.any(FormData)));

    fireEvent.click(screen.getByRole("button", { name: "Invite members" }));
    const emailInput = screen.getByRole("textbox", { name: "Emails" });
    fireEvent.change(emailInput, { target: { value: "new@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Send invites" }));
    await waitFor(() => expect(apiState.post).toHaveBeenCalledWith("/api/organizations/org_northwind/invitations", { emailAddresses: ["new@example.com"], role: "org:member" }));

    fireEvent.click(screen.getByRole("button", { name: "Delete organization" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Delete organization" }).at(-1)!);
    await waitFor(() => expect(apiState.delete).toHaveBeenCalledWith("/api/organizations/org_northwind"));
    expect(clerkState.setActive).toHaveBeenCalledWith({ organization: null });
  });

  it("wires member leave and last-admin handoff", async () => {
    const memberOrganization = { ...northwind, role: "org:member" as const };
    apiState.get.mockImplementation(async (path: string) => {
      if (path === "/api/organizations") return { complete: true, organizations: [memberOrganization] };
      if (path === "/api/organizations/org_northwind/members") return { members };
      throw new Error(`Unexpected path: ${path}`);
    });
    apiState.patch.mockResolvedValue({ ok: true });
    apiState.delete.mockResolvedValue({ ok: true });

    render(<OrganizationSection />);
    await screen.findByText(/Nima Boscarino/);
    fireEvent.click(screen.getByRole("button", { name: "Leave Northwind" }));
    fireEvent.click(screen.getByRole("button", { name: "Leave", exact: true }));
    await waitFor(() => expect(apiState.delete).toHaveBeenCalledWith("/api/organizations/org_northwind/members/user_nima"));
    expect(clerkState.setActive).toHaveBeenCalledWith({ organization: null });

    cleanup();
    clerkState.setActive.mockClear();
    apiState.get.mockImplementation(async (path: string) => {
      if (path === "/api/organizations") return { complete: true, organizations: [{ ...northwind, memberCount: 2 }] };
      if (path === "/api/organizations/org_northwind/members") return { members };
      if (path === "/api/organizations/org_northwind/invitations") return { invitations: [] };
      throw new Error(`Unexpected path: ${path}`);
    });
    render(<OrganizationSection />);
    await screen.findByText(/only Admin/i);
    fireEvent.click(screen.getByRole("button", { name: "Make someone Admin" }));
    fireEvent.click(screen.getByRole("button", { name: "Make Admin" }));
    await waitFor(() => expect(apiState.patch).toHaveBeenCalledWith("/api/organizations/org_northwind/members/user_ava", { role: "org:admin" }));
  });
});

describe("Organization → Connections wiring (Web Desktop and Web Canvas Settings)", () => {
  // Fault: the admin panel is not mounted, reads the wrong route, or members miss the visibility notice.
  it("loads the admin panel from the org MCP routes and shows members only the notice", async () => {
    const fetchMock = vi.fn(async (url: string) => new Response(JSON.stringify(url.includes("/usage?")
      ? { rows: [], truncated: false, updatedAt: "2026-11-12T09:30:00.000Z" }
      : { servers: [], members: [{ actorId: "user_ava", displayName: "Ava Chen", blockedServerDefIds: [], connections: [{
        connectionId: "11111111-1111-4111-8111-111111111111", name: "Linear", host: "mcp.linear.app", serverDefIds: ["mcp.linear.app", "linear"],
        status: "ready", enabled: true, connectedAt: "2026-11-01T00:00:00.000Z", lastUsedAt: null }] }] }),
    { headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      apiState.get.mockImplementation(async (path: string) => {
        if (path === "/api/organizations") return { complete: true, organizations: [northwind] };
        if (path === "/api/organizations/org_northwind/members") return { members };
        if (path === "/api/organizations/org_northwind/invitations") return { invitations: [] };
        throw new Error(`Unexpected path: ${path}`);
      });
      render(<OrganizationSection />);
      expect(await screen.findByRole("list", { name: "Connections for Ava Chen" })).toBeTruthy();
      expect(fetchMock.mock.calls.map(([url]) => new URL(url).pathname)).toContain("/api/orgs/org_northwind/mcp/connections");
      expect(screen.getByRole("note").textContent).toContain("never see your credentials");
      cleanup();

      fetchMock.mockClear();
      render(<OrganizationSectionView organization={{ ...northwind, role: "org:member" }} currentActorId="user_ava" members={members} invitations={[]}
        onOpenInvite={() => undefined} connections={<OrganizationMcpVisibilityNotice />} />);
      expect(screen.getByRole("note")).toBeTruthy();
      expect(screen.queryByRole("region", { name: "Connections" })).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("Organization page switcher (Web Desktop and Web Canvas Settings)", () => {
  function organizationsRoute(organizations: OrganizationManagementSummary[]) {
    apiState.get.mockImplementation(async (path: string) => {
      if (path === "/api/organizations") return { complete: true, organizations };
      if (path.startsWith("/api/organizations/org_northwind/members")) return { members };
      if (path === "/api/organizations/org_northwind/invitations") return { invitations: [] };
      throw new Error(`Unexpected path: ${path}`);
    });
  }

  // Fault: the page offers no way to change the active organization, or the menu links back to the page itself.
  it("switches the active organization from the page header without a self-link to settings", async () => {
    organizationsRoute([northwind, acme]);
    render(<OrganizationSection />);
    await screen.findByText(/Nima Boscarino/);

    const trigger = screen.getByRole("button", { name: "Switch organization, current organization Northwind" });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    expect(await screen.findByRole("menuitem", { name: "Invite members" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Organization settings" })).toBeNull();
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Acme Studio/ }));

    expect(clerkState.setActive).toHaveBeenCalledWith({ organization: "org_acme" });
    expect(readOrganizationSelection("user_nima")).toBe("org_acme");
    expect(screen.getByText("nima@example.com")).toBeTruthy();
  });

  it("uses Team's invite guidance when the account has no organization", async () => {
    clerkState.organization = null;
    apiState.get.mockResolvedValue({ complete: true, organizations: [] });
    render(<OrganizationSection />);
    expect(await screen.findByRole("heading", { name: "No organization" })).toBeTruthy();
    expect(screen.getByText("Open an invite link to join.")).toBeTruthy();
    expect(screen.queryByText(/Select an organization/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Choose organization|Switch organization/ })).toBeNull();
    cleanup();
    apiState.get.mockResolvedValue({ complete: false, organizations: [] });
    render(<OrganizationSection />);
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.getByRole("alert").textContent).toContain("Couldn't load all your organizations.");
    expect(screen.queryByText("Open an invite link to join.")).toBeNull();
    apiState.get.mockResolvedValue({ complete: true, organizations: [] });
    fireEvent.click(retry);
    expect(await screen.findByText("Open an invite link to join.")).toBeTruthy();
  });

  // Fault: a user on Personal is told to use a title-bar switcher that no longer exists.
  it("offers the switcher in the no-organization state", async () => {
    clerkState.organization = null;
    organizationsRoute([northwind, acme]);
    render(<OrganizationSection />);

    expect(await screen.findByText("Choose an organization to see its members and settings.")).toBeTruthy();
    expect(screen.queryByText(/title bar/)).toBeNull();
    const trigger = screen.getByRole("button", { name: "Switch organization, current organization Personal" });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /Northwind/ }));
    expect(clerkState.setActive).toHaveBeenCalledWith({ organization: "org_northwind" });
  });

  it("keeps the member count as plain text for members when the settings action is hidden", () => {
    render(
      <DropdownMenuPrimitive.Root defaultOpen>
        <OrganizationSwitcherView organizations={[acme]} organizationId={acme.organizationId} onSelect={() => undefined} onOpenInvite={() => undefined} showSettingsAction={false} />
      </DropdownMenuPrimitive.Root>,
    );
    expect(screen.queryByRole("button", { name: "View 8 members" })).toBeNull();
    expect(screen.getByText("8 members")).toBeTruthy();
  });
});
