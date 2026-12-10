// @vitest-environment jsdom
// Spec 2789 §19 journeys 100.7 and 100.6 (ENG-767): Web Studio's Team sharing host. The Inbox's invitations come from
// WS-11's pending-shares source over the Clerk session's collaboration direct API for the verified selected organization;
// the offline view's presentation comes only from what this session already verified (the Team roster and the accepted
// directory), with no request of its own.
// Faults detected: a source while the flag is off, signed out, or for an organization the session has not selected; a
// source bound to the wrong actor or organization; a source (and its list) surviving an organization or session change;
// the shared tab's pending state not finding its invitation; offlinePresentation naming an owner or items from another
// organization, owner, runtime or session, inventing a computer name, or making a request; the provider dropping it.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ value: { isSignedIn: true, userId: "user_a", sessionId: "sess_a", orgId: "org_alpha1" } as Record<string, unknown> }));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => auth.value }));
vi.mock("../../shell/src/components/terminal/ShellSharedTerminal", () => ({ ShellSharedTerminal: () => null }));

const OWNER_RUNTIME = "vps-0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f";
const SCOPE = "10000000-0000-4000-8000-000000000001";
const INVITATION = "20000000-0000-4000-8000-000000000001";
const LOCATOR = { scopeId: SCOPE, runtimeId: OWNER_RUNTIME, ownerId: "user_nima", kind: "folder" as const, authorityGeneration: 2 };
type Api = ReturnType<typeof makeApi>;
function makeApi() {
  const offline = Object.assign(new Error("offline"), { name: "CollaborationDirectError", code: "host_offline" });
  return {
    getDiscovery: vi.fn(async () => ({ items: [{ ...LOCATOR, status: "invited", organizationId: auth.value.orgId, invitationId: INVITATION }] })),
    getOrganizationShared: vi.fn(async (organizationId: string) => ({ items: [
      { ...LOCATOR, organizationId, state: "available", role: "editor", title: "kiki" },
      { ...LOCATOR, scopeId: "10000000-0000-4000-8000-000000000002", ownerId: "user_other", organizationId, state: "available", role: "viewer", title: "not theirs" },
      { ...LOCATOR, scopeId: "10000000-0000-4000-8000-000000000003", runtimeId: "owned-elsewhere", organizationId, state: "available", role: "viewer", title: "other computer" },
    ] })),
    direct: {
      request: vi.fn(async (_scope: string, method: string) => (method === "GET" ? {
        id: INVITATION, scopeId: SCOPE, owner: { actorId: "user_nima", displayName: "Nima" }, target: { actorId: auth.value.userId, displayName: "Me" },
        scopeKind: "folder", role: "editor", status: "pending", expiresAt: "2027-01-01T10:00:00.000Z", revision: "4",
      } : { scopeId: SCOPE })),
      requestScope: vi.fn(async () => { throw offline; }),
      close: vi.fn(),
    },
  };
}
const created = vi.hoisted(() => [] as unknown[]);
const released = vi.hoisted(() => [] as unknown[]);
vi.mock("../../shell/src/lib/collaboration", async (load) => ({
  ...(await load<object>()),
  createShellCollaborationApi: () => { const api = makeApi(); created.push(api); return api; },
  releaseShellCollaborationApi: (api: unknown) => { released.push(api); },
}));

import { StudioSharedSurface, studioSharedRef } from "@matrix-os/ui/studio";
import { OrganizationStateProvider, type OrganizationMembershipState } from "../../shell/src/lib/collaboration-organization-state";
import { useWebStudioTeamSharing } from "../../shell/src/lib/studio-team-sharing";
import { withWebSharedPresentationMembers } from "../../shell/src/lib/studio-shared-presentation";
import { useWebTeamSharedDirectory } from "../../shell/src/components/organization/team-shared-directory";
import { WebStudioSharedProvider } from "../../shell/src/lib/studio-shared-host";

const member: OrganizationMembershipState = { status: "member", organizationId: "org_alpha1" };
const signedIn = { isSignedIn: true, userId: "user_a", sessionId: "sess_a", orgId: "org_alpha1" };
afterEach(() => { cleanup(); created.length = 0; released.length = 0; auth.value = { ...signedIn }; });

function wrapper(state: { current: OrganizationMembershipState }) {
  return ({ children }: { children: React.ReactNode }) => <OrganizationStateProvider value={state.current}>{children}</OrganizationStateProvider>;
}
const lastApi = () => created.at(-1) as Api;

describe("Web Studio Team sharing host", () => {
  it("has no invitations source with the flag off, signed out, without membership, or for an unselected organization", () => {
    const state = { current: member };
    expect(renderHook(() => useWebStudioTeamSharing(false), { wrapper: wrapper(state) }).result.current.invitations).toBeNull();
    state.current = { status: "loading", organizationId: null };
    expect(renderHook(() => useWebStudioTeamSharing(true), { wrapper: wrapper(state) }).result.current.invitations).toBeNull();
    state.current = { status: "member", organizationId: "org_other1" };
    expect(renderHook(() => useWebStudioTeamSharing(true), { wrapper: wrapper(state) }).result.current.invitations).toBeNull();
    state.current = member;
    auth.value = { isSignedIn: false, userId: null, sessionId: null, orgId: null };
    expect(renderHook(() => useWebStudioTeamSharing(true), { wrapper: wrapper(state) }).result.current.invitations).toBeNull();
    expect(created).toHaveLength(0);
  });

  it("lists the session actor's invitations for the selected organization and re-creates on an organization change", async () => {
    const state = { current: member };
    const view = renderHook(() => useWebStudioTeamSharing(true), { wrapper: wrapper(state) });
    await waitFor(() => expect(view.result.current.invitations?.items).toHaveLength(1));
    const first = lastApi();
    expect(first.direct.request).toHaveBeenCalledWith(SCOPE, "GET", `/api/collaboration/invitations/${INVITATION}`, undefined, undefined, expect.any(AbortSignal),
      { actorId: "user_a", organizationId: "org_alpha1", runtimeId: OWNER_RUNTIME });
    expect(view.result.current.invitations!.items[0]!.preview).toEqual({ ownerName: "Nima", role: "editor" });
    auth.value = { ...signedIn, orgId: "org_beta22" };
    state.current = { status: "member", organizationId: "org_beta22" };
    view.rerender();
    await waitFor(() => expect(lastApi()).not.toBe(first));
    expect(released).toContain(first);
    await waitFor(() => expect(lastApi().direct.request).toHaveBeenCalledWith(SCOPE, "GET", expect.any(String), undefined, undefined, expect.any(AbortSignal),
      { actorId: "user_a", organizationId: "org_beta22", runtimeId: OWNER_RUNTIME }));
  });

  it("the shared tab's pending state shows the invitation row for its locator", async () => {
    const view = renderHook(() => useWebStudioTeamSharing(true), { wrapper: wrapper({ current: member }) });
    await waitFor(() => expect(view.result.current.invitations?.items).toHaveLength(1));
    render(<>{view.result.current.renderInvitation?.({}, LOCATOR)}</>);
    expect(screen.getByText("Nima invited you to a folder")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Accept" })).toBeInTheDocument();
  });

  it("offline presentation comes only from this session's verified roster and directory, and makes no request", async () => {
    const state = { current: member };
    const sharing = renderHook(() => useWebStudioTeamSharing(true), { wrapper: wrapper(state) });
    const directory = renderHook(() => useWebTeamSharedDirectory("org_alpha1"));
    await act(async () => { await directory.result.current!.getOrganizationShared("org_alpha1"); });
    const team = withWebSharedPresentationMembers({ members: { list: vi.fn(async ({ organizationId }: { organizationId: string }) => ({
      organization: { organizationId }, members: [{ actorId: "user_nima", displayName: "Nima Naderi" }],
    })) } } as never);
    await team.members.list({ organizationId: "org_alpha1" });
    const calls = created.map((api) => (api as Api).direct.request.mock.calls.length + (api as Api).getDiscovery.mock.calls.length + (api as Api).getOrganizationShared.mock.calls.length);
    const present = sharing.result.current.offlinePresentation!;
    expect(present(LOCATOR, "org_alpha1")).toEqual({ ownerName: "Nima Naderi", items: [{ scopeId: SCOPE, title: "kiki", kind: "folder", role: "editor" }] });
    expect(present({ ...LOCATOR, ownerId: "user_nobody" }, "org_alpha1")).toBeNull();
    expect(present({ ...LOCATOR, runtimeId: "owned-unrelated" }, "org_alpha1")).toEqual({ ownerName: "Nima Naderi" });
    expect(present(LOCATOR, "org_beta22")).toBeNull();
    expect(created.map((api) => (api as Api).direct.request.mock.calls.length + (api as Api).getDiscovery.mock.calls.length + (api as Api).getOrganizationShared.mock.calls.length)).toEqual(calls);
    // Another session reads nothing from the first one's records.
    auth.value = { ...signedIn, userId: "user_b", sessionId: "sess_b" };
    sharing.rerender();
    expect(sharing.result.current.offlinePresentation?.(LOCATOR, "org_alpha1") ?? null).toBeNull();
  });

  it("the provider hands offlinePresentation to the shared tab's offline view", async () => {
    const offlinePresentation = vi.fn(() => ({ ownerName: "Nima", items: [{ scopeId: SCOPE, title: "kiki", kind: "folder" as const, role: "editor" as const }] }));
    render(<OrganizationStateProvider value={member}>
      <WebStudioSharedProvider close={() => undefined} offlinePresentation={offlinePresentation}>
        <StudioSharedSurface tabId="t1" tabRef={studioSharedRef(LOCATOR)!} />
      </WebStudioSharedProvider>
    </OrganizationStateProvider>);
    expect(await screen.findByText("The owner's computer is offline")).toBeInTheDocument();
    expect(screen.getByText("kiki")).toBeInTheDocument();
    expect(offlinePresentation).toHaveBeenCalledWith(expect.objectContaining({ scopeId: SCOPE }), "org_alpha1");
  });
});
