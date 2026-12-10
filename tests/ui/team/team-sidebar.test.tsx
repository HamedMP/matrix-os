// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen, waitFor, fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OrganizationGroup, TeamMember } from "../../../packages/contracts/src/team-org.js";
import { createTeamClient } from "../../../packages/ui/src/team/team-client.js";
import { registerTeamSidebarGroup, teamSidebarGroups } from "../../../packages/ui/src/team/team-sidebar-groups.js";
import { deriveTeamSidebar, SECTION_ROW_CAP } from "../../../packages/ui/src/team/team-sidebar-model.js";
import { TeamSidebar } from "../../../packages/ui/src/team/TeamSidebar.js";
import { TeamSharedWithMe } from "../../../packages/ui/src/team/TeamSharedWithMe.js";
import { registerTeamStudioWith } from "../../../packages/ui/src/team/studio-registration.js";
import { sidebarPanes } from "../../../packages/ui/src/studio/registry/registries.js";

afterEach(() => {
  cleanup();
  teamSidebarGroups.clear();
});

const org = "org_2side00000000000000000001";
const person = (name: string, index: number, role: TeamMember["role"] = "org:member"): TeamMember => ({ actorId: `user_${name.toLowerCase()}${index}`, displayName: name, role, joinedAt: "2026-12-01T00:00:00.000Z" });
const yuhan = person("Yuhan", 1, "org:admin");
const nima = person("Nima", 2);
const amin = person("Amin", 3);
const group = (name: string, members: TeamMember[], index: number): OrganizationGroup => ({ groupId: `00000000-0000-4000-8000-00000000000${index}`, name, memberCount: members.length, memberActorIds: members.map((member) => member.actorId), revision: 1 });

describe("Team sidebar model (3189:150918)", () => {
  const base = { memberCount: 3, query: "", viewerIsAdmin: true, boardOpenCount: null, analyticsAvailable: false };

  it("puts one section per team with counts and everyone else last", () => {
    const view = deriveTeamSidebar({ ...base, members: [yuhan, nima, amin], groups: [group("Engineering", [yuhan, nima], 1)] });
    expect(view.sections.map((entry) => entry.title)).toEqual(["ENGINEERING · 2", "EVERYONE ELSE · 1"]);
    expect(view.sections[0]!.rows.map((entry) => [entry.name, entry.detail])).toEqual([["Yuhan", "Admin"], ["Nima", "Member"]]);
  });

  it("hides Board and Analytics without a source instead of showing zeros", () => {
    const view = deriveTeamSidebar({ ...base, members: [yuhan], groups: [] });
    expect(view.nav.map((item) => item.id)).toEqual(["overview"]);
    expect(deriveTeamSidebar({ ...base, members: [yuhan], groups: [], boardOpenCount: 23, analyticsAvailable: true }).nav.map((item) => item.detail)).toEqual(["3", "23 open", null]);
  });

  it("filters by search, and says so when nobody matches", () => {
    const view = deriveTeamSidebar({ ...base, members: [yuhan, nima, amin], groups: [group("Engineering", [yuhan, nima], 1)], query: "ami" });
    expect(view.sections.map((entry) => entry.title)).toEqual(["EVERYONE ELSE · 1"]);
    expect(deriveTeamSidebar({ ...base, members: [yuhan], groups: [], query: "zz" }).noMatches).toBe(true);
  });

  it("keeps the rendered rows bounded for a 2,000-person org", () => {
    const members = Array.from({ length: 2_000 }, (_, index) => person("Member", index));
    const view = deriveTeamSidebar({ ...base, memberCount: 2_000, members, groups: [] });
    expect(view.sections[0]!.rows).toHaveLength(SECTION_ROW_CAP);
    expect(view.sections[0]!.hiddenCount).toBe(2_000 - SECTION_ROW_CAP);
  });
});

describe("Team sidebar pane with the group slot", () => {
  const roster = { organization: { organizationId: org, name: "Acme", memberCount: 3, membershipEpoch: 1 }, viewerRole: "org:admin", members: [yuhan, nima, amin], observedAt: new Date().toISOString() };
  const client = createTeamClient(async (_method, path) => path.includes("/groups")
    ? { status: 200, body: { groups: [group("Engineering", [yuhan, nima], 1)] } }
    : { status: 200, body: roster });

  it("uses the current host flag and organization for contributions to the Team pane", async () => {
    let activeOrg: { organizationId: string; name: string } | null = { organizationId: org, name: "Acme Studio" };
    let discoverOn = false;
    const active = () => activeOrg;
    const dispose = registerTeamStudioWith({ openTab() {}, openSettings() {} }, {
      client, useActiveOrganization: active, getActiveOrganization: active, useInviteLinksEnabled: () => false,
      useSidebarFlagLookup: () => (flag: string) => flag === "studio_v2_discover" && discoverOn,
    });
    try {
      registerTeamSidebarGroup({ id: "discovery", order: 10, flag: "studio_v2_discover",
        component: ({ organizationId, organizationName }) => <button data-org={organizationId}>Interviews in {organizationName}</button> });
      const Pane = sidebarPanes.get("team")!.component;
      const pane = render(<Pane />);
      await screen.findByText("Overview");
      expect(screen.queryByRole("button", { name: /Interviews/ })).toBeNull();
      discoverOn = true;
      pane.rerender(<Pane />);
      expect((await screen.findByRole("button", { name: "Interviews in Acme Studio" })).dataset.org).toBe(org);
      fireEvent.change(screen.getByLabelText("Search team"), { target: { value: "private search" } });
      activeOrg = { organizationId: "org_second00000000000000001", name: "Northwind" };
      pane.rerender(<Pane />);
      expect((await screen.findByRole("button", { name: "Interviews in Northwind" })).dataset.org).toBe(activeOrg.organizationId);
      expect(screen.queryByRole("button", { name: "Interviews in Acme Studio" })).toBeNull();
      activeOrg = null;
      pane.rerender(<Pane />);
      expect(screen.queryByRole("navigation", { name: "Team" })).toBeNull();
    } finally { dispose(); }
  });

  it("renders a registered Discovery group above the people, and nothing when none is registered", async () => {
    render(<TeamSidebar client={client} organizationId={org} organizationName={roster.organization.name} />);
    expect(await screen.findByText("ENGINEERING · 2")).toBeTruthy();
    expect(screen.queryByText("Discovery")).toBeNull();
    cleanup();
    registerTeamSidebarGroup({ id: "discovery", order: 10, flag: "studio_v2_discover", component: () => <p>Discovery</p> });
    render(<TeamSidebar client={client} organizationId={org} organizationName={roster.organization.name} isFlagOn={() => true} />);
    expect(await screen.findByText("Discovery")).toBeTruthy();
    cleanup();
    render(<TeamSidebar client={client} organizationId={org} organizationName={roster.organization.name} isFlagOn={(flag) => flag !== "studio_v2_discover"} />);
    await screen.findByText("ENGINEERING · 2");
    expect(screen.queryByText("Discovery")).toBeNull();
  });

  it("searches the team", async () => {
    render(<TeamSidebar client={client} organizationId={org} organizationName={roster.organization.name} />);
    await screen.findByText("ENGINEERING · 2");
    fireEvent.change(screen.getByLabelText("Search team"), { target: { value: "amin" } });
    await waitFor(() => expect(screen.getAllByTestId("team-sidebar-row").map((entry) => entry.textContent)).toEqual(["AminMember"]));
  });

  it("opens the exact accepted share from the flagged Team pane and clears it on organization change", async () => {
    const locator = { scopeId: "10000000-0000-4000-8000-000000000101", runtimeId: "vps-owner-1", ownerId: yuhan.actorId,
      kind: "chat", authorityGeneration: 3 } as const;
    const page = { items: [{ ...locator, organizationId: org, state: "available", role: "viewer", title: "Design review" } as const] };
    const getOrganizationShared = vi.fn(async (organizationId: string) => organizationId === org ? page : { items: [] });
    const directory = { getOrganizationShared };
    const openShared = vi.fn();
    let activeOrg = { organizationId: org, name: "Acme" };
    let enabled = false;
    const active = () => activeOrg;
    const dispose = registerTeamStudioWith({ openTab() {}, openSettings() {} }, {
      client, useActiveOrganization: active, getActiveOrganization: active, useInviteLinksEnabled: () => false,
      useSidebarFlagLookup: () => (flag) => flag === "studio_v2_team_sharing" && enabled,
      useSharedDirectory: () => directory, openShared,
    });
    try {
      const Pane = sidebarPanes.get("team")!.component;
      const pane = render(<Pane />);
      await screen.findByText("ENGINEERING · 2");
      expect(getOrganizationShared).not.toHaveBeenCalled();
      enabled = true;
      pane.rerender(<Pane />);
      fireEvent.click(await screen.findByRole("button", { name: /Design review/ }));
      expect(openShared).toHaveBeenCalledWith(locator);
      expect(screen.getByRole("region", { name: "Shared with me" }).classList.contains("ph-no-capture")).toBe(true);
      activeOrg = { organizationId: "org_second00000000000000001", name: "Northwind" };
      pane.rerender(<Pane />);
      expect(screen.queryByRole("button", { name: /Design review/ })).toBeNull();
      await waitFor(() => expect(getOrganizationShared).toHaveBeenLastCalledWith(activeOrg.organizationId, undefined));
    } finally { dispose(); }
  });

  it("groups one owner’s different computers separately and retries an offline row without opening it", async () => {
    const locator = { ownerId: yuhan.actorId, organizationId: org, authorityGeneration: 3 };
    const getOrganizationShared = vi.fn(async () => ({ items: [
      { ...locator, scopeId: "10000000-0000-4000-8000-000000000101", runtimeId: "vps-owner-1", kind: "chat", state: "available",
        role: "viewer", title: "Design review" } as const,
      { ...locator, scopeId: "10000000-0000-4000-8000-000000000102", runtimeId: "vps-owner-1", kind: "folder", state: "available",
        role: "editor", title: "Web" } as const,
      { ...locator, scopeId: "10000000-0000-4000-8000-000000000103", runtimeId: "vps-owner-2", kind: "terminal", state: "offline" } as const,
    ] }));
    const onOpen = vi.fn();
    render(<TeamSharedWithMe directory={{ getOrganizationShared }} organizationId={org} members={[yuhan]} onOpen={onOpen} />);

    const chatGroup = (await screen.findByRole("button", { name: /Design review/ })).closest("ul");
    expect(screen.getByRole("button", { name: "Web, Editor" }).closest("ul")).toBe(chatGroup);
    const retry = screen.getByRole("button", { name: "Retry Shared terminal" });
    expect(retry.closest("ul")).not.toBe(chatGroup);
    fireEvent.click(retry);
    await waitFor(() => expect(getOrganizationShared).toHaveBeenCalledTimes(2));
    expect(onOpen).not.toHaveBeenCalled();
  });
});
