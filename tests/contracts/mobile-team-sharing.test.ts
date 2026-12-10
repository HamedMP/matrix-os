import { describe, expect, it } from "vitest";

import {
  MOBILE_SHARING_COPY,
  MOBILE_SHARING_ERRORS,
  mobileInvitationView,
  teamSharingErrorText,
  mobileRoleLine,
  sharedWithMeGroups,
  type MobileDiscoveryItem as CollaborationDiscoveryItem,
} from "../../packages/contracts/src/mobile.js";

const base = { runtimeId: "rt_mac", ownerId: "user_nima", authorityGeneration: 1 } as const;
const scope = (id: string, kind: string, role: string) => ({
  id, ownerId: "user_nima", kind, resourceId: `r_${id}`, membershipMode: "direct", lifecycle: "shared", revision: "3", authEpoch: "1", authorityGeneration: "1", role,
  capabilities: { read: true, discuss: role !== "viewer", manageMembers: false, requestAi: false, observeTerminal: true },
});
const labels = {
  owner: (ownerId: string) => ({ user_nima: "Nima", user_hamed: "Hamed" })[ownerId] ?? null,
  computer: (_ownerId: string, runtimeId: string) => ({ rt_mac: "MacBook Pro", rt_vm: "Studio VM" })[runtimeId] ?? null,
  organization: () => "Acme",
};

const invited = {
  ...base, status: "invited", scopeId: "sc_kiki", kind: "project", invitationId: "inv_1", organizationId: "org_acme",
  resource: { id: "inv_1", scopeId: "sc_kiki", owner: { actorId: "user_nima", displayName: "Nima" }, target: { actorId: "user_me", displayName: "Me" }, scopeKind: "project", role: "editor", status: "pending", expiresAt: "2026-12-17T00:00:00.000Z", revision: "7" },
} as unknown as CollaborationDiscoveryItem;

describe("Figma 100.10 frame 1 · invitation preview on phones (§19)", () => {
  it("says who invited you, to what kind, whose computer and the role, never the resource name before Accept", () => {
    expect(mobileInvitationView(invited, labels)).toEqual({
      key: "inv_1",
      initial: "N",
      title: "Nima invited you to a project",
      kind: "Project",
      role: "Editor",
      where: "On Nima · MacBook Pro · Acme",
      whatYoullGet: "Everything in this project, now and later: files, chats and terminals.",
      note: MOBILE_SHARING_COPY.phoneNote,
      decision: { kind: "invitation", invitationId: "inv_1", expectedRevision: "7" },
      canDecline: true,
    });
    expect(MOBILE_SHARING_COPY.phoneNote).toBe("On your phone you can look. Edit and type on a computer.");
  });

  it("an invitation whose computer is offline cannot be decided yet", () => {
    const offline = { ...base, status: "invited", scopeId: "sc_t", kind: "terminal", invitationId: "inv_2", home: "offline" } as unknown as CollaborationDiscoveryItem;
    const view = mobileInvitationView(offline, labels);
    expect(view?.title).toBe("Nima invited you to a terminal");
    expect(view?.decision).toBeNull();
    expect(view?.where).toBe("On Nima · MacBook Pro · Offline");
  });

  it("a first-open team grant can be accepted but not declined (no grant decline route yet)", () => {
    const grant = { ...base, status: "organization_pending", scopeId: "sc_c", kind: "chat", organizationId: "org_acme", grantId: "gr_1" } as unknown as CollaborationDiscoveryItem;
    const view = mobileInvitationView(grant, labels);
    expect(view?.title).toBe("Nima shared a chat with your team");
    expect(view?.decision).toEqual({ kind: "grant", scopeId: "sc_c", grantId: "gr_1" });
    expect(view?.canDecline).toBe(false);
  });

  it("accepted items are not invitations", () => {
    const accepted = { ...base, status: "accepted", scopeId: "sc_x", kind: "chat" } as unknown as CollaborationDiscoveryItem;
    expect(mobileInvitationView(accepted, labels)).toBeNull();
  });
});

describe("team sharing errors on phones (t22n P2)", () => {
  it("shows only reviewed copy: a phone's own refusals pass, anything else (Zod issues, transport errors) reads generic", () => {
    expect(teamSharingErrorText(new Error(MOBILE_SHARING_ERRORS.homeOffline))).toBe("Their computer isn't answering. Try again later.");
    expect(teamSharingErrorText(new Error(MOBILE_SHARING_ERRORS.grantDecline))).toBe("Declining a team share isn't available yet.");
    expect(teamSharingErrorText(new Error('[{"code":"invalid_type","path":["expectedRevision"]}]'))).toBe(MOBILE_SHARING_ERRORS.generic);
    expect(teamSharingErrorText(new Error("fetch failed: ECONNREFUSED 10.0.0.4:4000"))).toBe(MOBILE_SHARING_ERRORS.generic);
    expect(teamSharingErrorText("boom")).toBe(MOBILE_SHARING_ERRORS.generic);
    expect(teamSharingErrorText(null)).toBeNull();
  });
});

describe("Figma 100.10 frame 2 · Shared with me on phones", () => {
  it("reads a Desktop Editor as read only here, and a Viewer plainly", () => {
    expect(mobileRoleLine("editor", null)).toBe("Editor · read only here");
    expect(mobileRoleLine("viewer", null)).toBe("Viewer");
    expect(mobileRoleLine("viewer", "1 h ago")).toBe("Viewer · last seen 1 h ago");
    expect(mobileRoleLine(null, "1 h ago")).toBe("Last seen 1 h ago");
  });

  it("groups accepted items by owner and computer, with availability, and hides denied or unrecognized ones", () => {
    const items = [
      { ...base, status: "accepted", scopeId: "sc_kiki", kind: "project", resource: { scope: scope("sc_kiki", "project", "editor"), project: { id: "r_sc_kiki", scopeId: "sc_kiki", status: "active", resources: [], revision: 1 }, overview: { projectId: "r_sc_kiki", scopeId: "sc_kiki", name: "kiki", status: "active", chats: [] } } },
      { ...base, status: "accepted", scopeId: "sc_chat", kind: "chat", resource: { scope: scope("sc_chat", "chat", "viewer"), chat: { id: "r_sc_chat", scopeId: "sc_chat", title: "Fix login redirect", lifecycle: "active", revision: 1, messageCount: 4 } } },
      { ...base, ownerId: "user_hamed", runtimeId: "rt_vm", status: "accepted", scopeId: "sc_term", kind: "terminal", home: "offline" },
      { ...base, status: "accepted", scopeId: "sc_denied", kind: "chat", home: "denied" },
      { ...base, status: "accepted", scopeId: "sc_gone", kind: "chat", home: "unauthenticated" },
      invited,
    ] as unknown as CollaborationDiscoveryItem[];
    expect(sharedWithMeGroups(items, labels)).toEqual([
      {
        key: "user_nima/rt_mac", owner: "Nima", initial: "N", computer: "MacBook Pro", availability: "online",
        rows: [
          { scopeId: "sc_kiki", kind: "project", title: "kiki", roleLine: "Editor · read only here", locator: { scopeId: "sc_kiki", ownerId: "user_nima", runtimeId: "rt_mac", kind: "project", authorityGeneration: 1 } },
          { scopeId: "sc_chat", kind: "chat", title: "Fix login redirect", roleLine: "Viewer", locator: { scopeId: "sc_chat", ownerId: "user_nima", runtimeId: "rt_mac", kind: "chat", authorityGeneration: 1 } },
        ],
      },
      {
        key: "user_hamed/rt_vm", owner: "Hamed", initial: "H", computer: "Studio VM", availability: "offline",
        rows: [
          { scopeId: "sc_term", kind: "terminal", title: "Shared terminal", roleLine: "Offline", locator: { scopeId: "sc_term", ownerId: "user_hamed", runtimeId: "rt_vm", kind: "terminal", authorityGeneration: 1 } },
        ],
      },
    ]);
  });

  it("names an unknown owner or computer generically", () => {
    const items = [{ ...base, ownerId: "user_x", runtimeId: "rt_x", status: "accepted", scopeId: "sc_1", kind: "chat", home: "offline" }] as unknown as CollaborationDiscoveryItem[];
    expect(sharedWithMeGroups(items, labels)[0]).toMatchObject({ owner: "Someone", initial: "?", computer: "Their computer" });
  });
});
