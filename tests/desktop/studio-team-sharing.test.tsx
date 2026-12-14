// @vitest-environment jsdom
// Spec 2789 §19 journeys 100.7 and 100.6 (ENG-767): Electron Studio's Team sharing host. The Inbox's invitations come
// from WS-11's pending-shares source over the renderer's collaboration direct API for the trusted core's signed-in user
// and verified organization; the offline view's presentation comes only from what this session already verified.
// Faults detected: a source while the flag is off, signed out, or before membership is verified; a source bound to the
// wrong actor or organization, or surviving an organization change; the shared tab's pending state not finding its
// invitation; offlinePresentation naming an owner or items from another organization, owner, runtime or session, or
// making a request; the provider dropping it.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(async () => ({ value: null })), onEvent: vi.fn(() => () => {}) }));
vi.mock("@desktop/renderer/src/features/terminal/DesktopSharedTerminal", () => ({ DesktopSharedTerminal: () => null }));

const OWNER_RUNTIME = "vps-0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f";
const SCOPE = "10000000-0000-4000-8000-000000000001";
const INVITATION = "20000000-0000-4000-8000-000000000001";
const LOCATOR = { scopeId: SCOPE, runtimeId: OWNER_RUNTIME, ownerId: "user_nima", kind: "folder" as const, authorityGeneration: 2 };
const session = vi.hoisted(() => ({ userId: "user_a", organizationId: "org_alpha1" }));
type Api = ReturnType<typeof makeApi>;
function makeApi() {
  const offline = Object.assign(new Error("offline"), { name: "CollaborationDirectError", code: "host_offline" });
  return {
    getDiscovery: vi.fn(async () => ({ items: [{ ...LOCATOR, status: "invited", organizationId: session.organizationId, invitationId: INVITATION }] })),
    getOrganizationShared: vi.fn(async (organizationId: string) => ({ items: [
      { ...LOCATOR, organizationId, state: "available", role: "editor", title: "kiki" },
      { ...LOCATOR, scopeId: "10000000-0000-4000-8000-000000000002", ownerId: "user_other", organizationId, state: "available", role: "viewer", title: "not theirs" },
    ] })),
    direct: {
      request: vi.fn(async (_scope: string, method: string) => (method === "GET" ? {
        id: INVITATION, scopeId: SCOPE, owner: { actorId: "user_nima", displayName: "Nima" }, target: { actorId: session.userId, displayName: "Me" },
        scopeKind: "folder", role: "editor", status: "pending", expiresAt: "2027-01-01T10:00:00.000Z", revision: "4",
      } : { scopeId: SCOPE })),
      requestScope: vi.fn(async () => { throw offline; }),
      close: vi.fn(),
    },
  };
}
const created = vi.hoisted(() => [] as unknown[]);
const released = vi.hoisted(() => [] as unknown[]);
vi.mock("@desktop/renderer/src/lib/collaboration", async (load) => ({
  ...(await load<object>()),
  createDesktopCollaborationApi: () => { const api = makeApi(); created.push(api); return api; },
  releaseDesktopCollaborationApi: (api: unknown) => { released.push(api); },
}));

import { StudioSharedSurface, studioSharedRef } from "@matrix-os/ui/studio";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useDesktopStudioTeamSharing } from "@desktop/renderer/src/lib/studio-team-sharing";
import { withDesktopSharedPresentationMembers } from "@desktop/renderer/src/lib/studio-shared-presentation";
import { useDesktopTeamSharedDirectory } from "@desktop/renderer/src/features/organization/team-shared-directory";
import { DesktopStudioSharedProvider } from "@desktop/renderer/src/lib/studio-shared-host";

const initial = useConnection.getState();
const signedIn = { status: "signed-in" as const, userId: "user_a", platformHost: "https://app.matrix-os.com", organizationStatus: "member" as const, organizationId: "org_alpha1", authGeneration: 1 };
beforeEach(() => { useConnection.setState(signedIn); session.userId = "user_a"; session.organizationId = "org_alpha1"; });
afterEach(() => { cleanup(); created.length = 0; released.length = 0; useConnection.setState(initial, true); });
const lastApi = () => created.at(-1) as Api;
const callCount = () => created.map((api) => (api as Api).direct.request.mock.calls.length + (api as Api).getDiscovery.mock.calls.length + (api as Api).getOrganizationShared.mock.calls.length);

describe("Electron Studio Team sharing host", () => {
  it("has no invitations source with the flag off, signed out, or while membership loads", () => {
    expect(renderHook(() => useDesktopStudioTeamSharing(false)).result.current.invitations).toBeNull();
    useConnection.setState({ organizationStatus: "loading" });
    expect(renderHook(() => useDesktopStudioTeamSharing(true)).result.current.invitations).toBeNull();
    useConnection.setState({ ...signedIn, status: "signed-out", userId: null });
    expect(renderHook(() => useDesktopStudioTeamSharing(true)).result.current.invitations).toBeNull();
    expect(created).toHaveLength(0);
  });

  it("lists the signed-in user's invitations for the verified organization and re-creates on an organization change", async () => {
    const view = renderHook(() => useDesktopStudioTeamSharing(true));
    await waitFor(() => expect(view.result.current.invitations?.items).toHaveLength(1));
    const first = lastApi();
    expect(first.direct.request).toHaveBeenCalledWith(SCOPE, "GET", `/api/collaboration/invitations/${INVITATION}`, undefined, undefined, expect.any(AbortSignal),
      { actorId: "user_a", organizationId: "org_alpha1", runtimeId: OWNER_RUNTIME });
    session.organizationId = "org_beta22";
    act(() => { useConnection.setState({ organizationId: "org_beta22" }); });
    await waitFor(() => expect(lastApi()).not.toBe(first));
    expect(released).toContain(first);
    await waitFor(() => expect(lastApi().direct.request).toHaveBeenCalledWith(SCOPE, "GET", expect.any(String), undefined, undefined, expect.any(AbortSignal),
      { actorId: "user_a", organizationId: "org_beta22", runtimeId: OWNER_RUNTIME }));
  });

  it("the shared tab's pending state shows the invitation row for its locator", async () => {
    const view = renderHook(() => useDesktopStudioTeamSharing(true));
    await waitFor(() => expect(view.result.current.invitations?.items).toHaveLength(1));
    render(<>{view.result.current.renderInvitation?.({}, LOCATOR)}</>);
    expect(screen.getByText("Nima invited you to a folder")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Decline" })).toBeInTheDocument();
  });

  it("offline presentation comes only from this session's verified roster and directory, and makes no request", async () => {
    const sharing = renderHook(() => useDesktopStudioTeamSharing(true));
    const directory = renderHook(() => useDesktopTeamSharedDirectory("org_alpha1"));
    await act(async () => { await directory.result.current!.getOrganizationShared("org_alpha1"); });
    const team = withDesktopSharedPresentationMembers({ members: { list: vi.fn(async ({ organizationId }: { organizationId: string }) => ({
      organization: { organizationId }, members: [{ actorId: "user_nima", displayName: "Nima Naderi" }],
    })) } } as never);
    await team.members.list({ organizationId: "org_alpha1" });
    const before = callCount();
    const present = sharing.result.current.offlinePresentation!;
    expect(present(LOCATOR, "org_alpha1")).toEqual({ ownerName: "Nima Naderi", items: [{ scopeId: SCOPE, title: "kiki", kind: "folder", role: "editor" }] });
    expect(present({ ...LOCATOR, ownerId: "user_nobody" }, "org_alpha1")).toBeNull();
    expect(present({ ...LOCATOR, runtimeId: "owned-unrelated" }, "org_alpha1")).toEqual({ ownerName: "Nima Naderi" });
    expect(present(LOCATOR, "org_beta22")).toBeNull();
    expect(callCount()).toEqual(before);
    // A new auth generation (re-sign-in) reads nothing from the earlier session's records.
    act(() => { useConnection.setState({ authGeneration: 2 }); });
    expect(sharing.result.current.offlinePresentation?.(LOCATOR, "org_alpha1") ?? null).toBeNull();
  });

  it("the provider hands offlinePresentation to the shared tab's offline view", async () => {
    const offlinePresentation = vi.fn(() => ({ ownerName: "Nima", items: [{ scopeId: SCOPE, title: "kiki", kind: "folder" as const, role: "editor" as const }] }));
    render(<DesktopStudioSharedProvider close={() => undefined} offlinePresentation={offlinePresentation}>
      <StudioSharedSurface tabId="t1" tabRef={studioSharedRef(LOCATOR)!} />
    </DesktopStudioSharedProvider>);
    expect(await screen.findByRole("heading", { name: "Nima’s computer is offline" })).toBeInTheDocument();
    expect(screen.getByText("kiki")).toBeInTheDocument();
    expect(offlinePresentation).toHaveBeenCalledWith(expect.objectContaining({ scopeId: SCOPE }), "org_alpha1");
  });
});
