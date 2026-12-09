// @vitest-environment jsdom
import React from "react";
import { Hono } from "hono";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerDiscoveryWebStudio } from "../../../shell/src/components/discovery/discovery-studio.js";
import { registerDiscoveryDesktopStudio } from "../../../desktop/src/renderer/src/features/discovery/discovery-studio.js";
import { useDesktopFlagLookup } from "../../../desktop/src/renderer/src/features/studio/use-desktop-studio-flags.js";
import { useShellFlagLookup } from "../../../shell/src/components/studio/use-shell-studio-flags.js";
import { registerTeamStudioWith, createTeamClient, teamSidebarGroups } from "../../../packages/ui/src/team/index.js";
import { sidebarPanes, studioCommands, tabSurfaces } from "@matrix-os/ui/studio";
import type { StudioTabRef } from "@matrix-os/contracts/studio";
import { startDiscovery } from "../../../packages/gateway/src/startup/discovery.js";
import { createTestDb, programmeBody, staticGate } from "../../gateway/discovery/helpers.js";

const state = vi.hoisted(() => ({ org: "org_acme123" as string | null, enabled: true, collapsed: false }));
vi.mock("@clerk/nextjs", () => ({ useOrganization: () => ({ organization: state.org && { id: state.org } }) }));
vi.mock("@/lib/gateway", () => ({ getGatewayUrl: () => "http://gateway.test" }));
vi.mock("../../../shell/src/components/studio/use-shell-studio-flags", () => ({ useShellFlagLookup: () => () => state.enabled }));
vi.mock("../../../desktop/src/renderer/src/features/studio/use-desktop-studio-flags", () => ({ useDesktopFlagLookup: () => () => state.enabled }));
vi.mock("@/stores/studio/studio-shell", () => ({ useWebStudioShell: () => state.collapsed }));
vi.mock("../../../desktop/src/renderer/src/stores/studio/studio-shell", () => ({ useStudioShell: () => state.collapsed }));
vi.mock("../../../desktop/src/renderer/src/stores/connection", () => {
  const api = { baseUrl: "http://gateway.test" };
  return { useConnection: (select: (connection: object) => unknown) => select({ organizationId: state.org, api, runtimeSlot: "primary", authGeneration: 1 }) };
});

afterEach(() => {
  cleanup();
  teamSidebarGroups.clear();
  sidebarPanes.clear();
  studioCommands.clear();
  tabSurfaces.clear();
  vi.unstubAllGlobals();
});

describe.each([["Web", registerDiscoveryWebStudio, useShellFlagLookup], ["Electron", registerDiscoveryDesktopStudio, useDesktopFlagLookup]] as const)("%s Discover host", (_, register, useSidebarFlagLookup) => {
  it("uses the current organization's Team group and moves live navigation back into a collapsed tab", async () => {
    state.org = "org_Acme123";
    state.enabled = true;
    state.collapsed = false;
    const handle = await createTestDb();
    const runtime = await startDiscovery({ kysely: handle.db, ownerId: "owner_1", hostLabel: "Acme computer", gate: staticGate("all"), resolveActor: () => ({ actorId: "owner_1", role: "admin" }) });
    const gateway = new Hono().route("/api/discovery", runtime.routes);
    const pending = new Set<Promise<Response>>();
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = Promise.resolve(gateway.request(new Request(input, init)));
      pending.add(request);
      try { return await request; } finally { pending.delete(request); }
    });
    const openTab = vi.fn<(ref: StudioTabRef) => void>();
    const host = { openTab, openSettings: vi.fn() };
    const activeOrg = () => state.org ? { organizationId: state.org, name: state.org === "org_second123" ? "Second Org" : "Acme Studio" } : null;
    const team = createTeamClient(async (_method, path) => ({ status: 200, body: path.includes("/groups") ? { groups: [] } : {
      organization: { ...activeOrg(), memberCount: 0, membershipEpoch: 1 }, viewerRole: "org:admin", members: [], observedAt: new Date().toISOString(),
    } }));
    register(host);
    const dispose = registerTeamStudioWith(host, { client: team, useActiveOrganization: activeOrg, getActiveOrganization: activeOrg, useInviteLinksEnabled: () => false, useSidebarFlagLookup });
    try {
      await runtime.programmes!.create("owner_1", programmeBody);
      register(host);
      expect(sidebarPanes.list().filter(p => p.railId === "team").map(p => p.id)).toEqual(["team"]);
      expect(teamSidebarGroups.list().map(g => g.id)).toEqual(["discovery"]);
      const Team = sidebarPanes.get("team")!.component;
      const Tab = tabSurfaces.get("builtin:__discover__")!.component;
      const tree = (ref?: StudioTabRef) => <><Team />{ref && <Tab active tabId="discover" tabRef={ref} />}</>;
      const { rerender } = render(tree());
      const teamNav = screen.getByRole("navigation", { name: "Team" });
      const title = () => screen.getByRole("navigation", { name: "Discovery" }).querySelector(".mdisc-nav-title")?.textContent;
      expect(title()).toBe("Discover · Acme Studio");
      expect(within(teamNav).getByRole("button", { name: /Overview/ })).toBeTruthy();
      fireEvent.click(within(teamNav).getByRole("button", { name: "Interviews" }));
      const ref = openTab.mock.calls[0]![0];
      expect(ref).toMatchObject({ instance: state.org, params: { view: "interviews" } });
      rerender(tree(ref));
      await screen.findByText("No interviews yet");
      const nav = () => screen.getByRole("navigation", { name: "Discovery" });
      expect(teamNav.contains(nav())).toBe(true);
      expect(title()).toBe("Discover · Acme Studio");
      fireEvent.click(within(nav()).getByRole("button", { name: /^Programs/ }));
      fireEvent.click(await screen.findByRole("button", { name: /^Interviews: 0/ }));
      await screen.findByRole("region", { name: "Filtered invitations" });
      fireEvent.click(within(nav()).getByRole("button", { name: /^Programs/ }));
      await screen.findByRole("button", { name: /^Interviews: 0/ });
      expect(openTab).toHaveBeenCalledTimes(1);
      state.collapsed = true;
      rerender(tree(ref));
      expect(nav().closest(".mdisc-aside")).toBeTruthy();
      expect(title()).toBe("Discover · Acme Studio");
      state.collapsed = false;
      rerender(tree(ref));
      expect(teamNav.contains(nav())).toBe(true);
      state.enabled = false;
      rerender(tree());
      expect(within(teamNav).queryByRole("navigation", { name: "Discovery" })).toBeNull();
      state.enabled = true;
      state.org = "org_second123";
      rerender(tree(ref));
      expect(screen.getByText("Switch to this organization to open Discover.")).toBeTruthy();
      const switchedTeam = screen.getByRole("navigation", { name: "Team" });
      expect(within(switchedTeam).getByRole("navigation", { name: "Discovery" }).querySelector(".mdisc-nav-title")?.textContent).toBe("Discover · Second Org");
      fireEvent.click(within(switchedTeam).getByRole("button", { name: "Programs" }));
      expect(openTab.mock.calls.at(-1)?.[0]).toMatchObject({ instance: state.org });
      state.org = null;
      rerender(tree());
      expect(screen.queryByRole("navigation", { name: "Discovery" })).toBeNull();
    } finally {
      cleanup();
      dispose();
      await Promise.allSettled(pending);
      await runtime.close();
      await handle.destroy();
    }
  });

  it("D65: names the organization in the Team group and the collapsed tab, and switches name and target together", async () => {
    state.org = "org_Acme123";
    state.enabled = true;
    state.collapsed = false;
    const handle = await createTestDb();
    const runtime = await startDiscovery({ kysely: handle.db, ownerId: "owner_1", hostLabel: "Acme computer", gate: staticGate("all"), resolveActor: () => ({ actorId: "owner_1", role: "admin" }) });
    const gateway = new Hono().route("/api/discovery", runtime.routes);
    const pending = new Set<Promise<Response>>();
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = Promise.resolve(gateway.request(new Request(input, init)));
      pending.add(request);
      try { return await request; } finally { pending.delete(request); }
    });
    const openTab = vi.fn<(ref: StudioTabRef) => void>();
    register({ openTab, openSettings: vi.fn() });
    try {
      await runtime.programmes!.create("owner_1", programmeBody);
      // The D65 producer contract: WS-11 passes the active organization's id and display name.
      const Group = teamSidebarGroups.get("discovery")!.component as React.ComponentType<{ organizationId: string; organizationName: string }>;
      const Tab = tabSurfaces.get("builtin:__discover__")!.component;
      const title = () => screen.getByRole("navigation", { name: "Discovery" }).querySelector(".mdisc-nav-title")?.textContent;
      const tree = (org: { id: string; name: string } | null, ref?: StudioTabRef) => <>
        {org ? <div data-testid="team"><Group organizationId={org.id} organizationName={org.name} /></div> : null}
        {ref ? <Tab active tabId="discover" tabRef={ref} /> : null}
      </>;
      const acme = { id: "org_Acme123", name: "Acme Studio" };
      const { rerender } = render(tree(acme));
      expect(title()).toBe("Discover · Acme Studio");
      fireEvent.click(within(screen.getByTestId("team")).getByRole("button", { name: "Programs" }));
      const acmeRef = openTab.mock.calls.at(-1)![0];
      expect(acmeRef).toMatchObject({ instance: "org_Acme123" });
      rerender(tree(acme, acmeRef));
      await screen.findByRole("heading", { name: programmeBody.title });
      expect(title()).toBe("Discover · Acme Studio");
      // Collapsed rail: the tab's own navigation keeps the live name.
      state.collapsed = true;
      rerender(tree(acme, acmeRef));
      expect(screen.getByRole("navigation", { name: "Discovery" }).closest(".mdisc-aside")).toBeTruthy();
      expect(title()).toBe("Discover · Acme Studio");
      state.collapsed = false;
      // Switch organization: the name and the navigation target change together.
      state.org = "org_Northwind9";
      const northwind = { id: "org_Northwind9", name: "Northwind Labs" };
      rerender(tree(northwind));
      expect(title()).toBe("Discover · Northwind Labs");
      fireEvent.click(within(screen.getByTestId("team")).getByRole("button", { name: "Programs" }));
      expect(openTab.mock.calls.at(-1)![0]).toMatchObject({ instance: "org_Northwind9" });
      // Personal context: no organization, so no name.
      state.org = null;
      rerender(tree(null, { kind: "builtin", computerId: "computer:primary", path: "__discover__" } as StudioTabRef));
      await screen.findByRole("heading", { name: programmeBody.title });
      expect(title()).toBe("Discover");
    } finally {
      cleanup();
      await Promise.allSettled(pending);
      await runtime.close();
      await handle.destroy();
    }
  });
});
