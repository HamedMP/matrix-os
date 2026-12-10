import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react-native";

// ENG-767 §19 (Figma 100.10): phones decide invitations and open shares read only. Faults caught: a decision sent twice
// on a double tap, a grant offering a Decline that has no route, the resource name shown before Accept, a Desktop
// Editor's share opened with write access, or any content, discussion, AI, terminal-control or member write.
const INVITE = "11111111-1111-4111-8111-111111111111";
const SCOPE = "22222222-2222-4222-8222-222222222222";
const GRANT_SCOPE = "33333333-3333-4333-8333-333333333333";
const GRANT = "44444444-4444-4444-8444-444444444444";
const CHAT_SCOPE = "55555555-5555-4555-8555-555555555555";

const mockPush = jest.fn();
let mockParams: Record<string, string> = {};
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush, back: jest.fn(), replace: jest.fn() }), useLocalSearchParams: () => mockParams }));
jest.mock("@clerk/clerk-expo", () => ({ useAuth: () => ({ getToken: async () => "clerk-token" }) }));
jest.mock("expo-crypto", () => ({ randomUUID: () => "66666666-6666-4666-8666-666666666666" }));
jest.mock("@/lib/collaboration-events", () => ({ notifyCollaborationDiscoveryChanged: jest.fn() }));

const mockInvited = {
  status: "invited", scopeId: SCOPE, runtimeId: "rt_mac", ownerId: "user_nima", kind: "project", authorityGeneration: 1, invitationId: INVITE,
  resource: { id: INVITE, scopeId: SCOPE, owner: { actorId: "user_nima", displayName: "Nima" }, target: { actorId: "me", displayName: "Me" }, scopeKind: "project", role: "editor", status: "pending", expiresAt: "2026-12-17T00:00:00.000Z", revision: "7" },
};
const mockGrant = { status: "organization_pending", scopeId: GRANT_SCOPE, runtimeId: "rt_vm", ownerId: "user_hamed", kind: "terminal", authorityGeneration: 1, organizationId: "org_acme", grantId: GRANT };
const mockAccepted = {
  status: "accepted", scopeId: CHAT_SCOPE, runtimeId: "rt_mac", ownerId: "user_nima", kind: "chat", authorityGeneration: 1,
  resource: {
    scope: { id: CHAT_SCOPE, ownerId: "user_nima", kind: "chat", resourceId: "chat_1", membershipMode: "direct", lifecycle: "shared", revision: "1", authEpoch: "1", authorityGeneration: "1", role: "editor", capabilities: { read: true, discuss: true, manageMembers: false, requestAi: true, observeTerminal: false } },
    chat: { id: "chat_1", scopeId: CHAT_SCOPE, title: "Flaky reconnect test", lifecycle: "active", revision: "1", messageCount: "3" },
  },
};

// Every write the legacy request module offers, so a test fails the moment a phone screen reaches one.
const mockWrites = [
  "inviteCollaborationMember", "changeCollaborationMemberRole", "removeCollaborationMember", "revokeCollaborationInvitation",
  "postSharedChatDiscussion", "postSessionDiscussion", "postSharedAiRequest", "controlSharedAiRequest", "decideSharedAiApproval",
  "controlSharedTerminal", "updateSessionDiscussionReadState", "updateSharedChatReadState",
] as const;
const mockContentReads = ["fetchSharedChat", "fetchSharedChatMessages", "fetchSharedProject", "fetchSharedTerminal", "openCollaborationStream"] as const;
jest.mock("@/lib/requests/collaboration", () => {
  const module: Record<string, jest.Mock> = {
    fetchCollaborationInbox: jest.fn(async () => ({ items: [mockInvited, mockGrant] })),
    fetchSharedCollaborations: jest.fn(async () => ({ items: [mockAccepted] })),
    hydrateCollaborationDiscovery: jest.fn(async (_token: unknown, items: unknown) => items),
    acceptCollaborationInvitation: jest.fn(async () => ({ scopeId: "22222222-2222-4222-8222-222222222222" })),
    declineCollaborationInvitation: jest.fn(async () => ({ scopeId: "22222222-2222-4222-8222-222222222222" })),
    acceptCollaborationGrant: jest.fn(async () => ({ state: "active" })),
  };
  for (const name of [...mockWrites, ...mockContentReads]) module[name] = jest.fn(async () => ({}));
  return module;
});
const mockRequests = jest.requireMock<Record<string, jest.Mock>>("@/lib/requests/collaboration");

// Required after the fixtures exist: the request module's factory reads them on first load.
const { InboxInvitations } = require("@/components/team-sharing/InboxInvitations") as typeof import("@/components/team-sharing/InboxInvitations");
const SharedWithMeRoute = (require("../../app/(studio)/shared/index") as typeof import("../../app/(studio)/shared/index")).default;
const SharedItemRoute = (require("../../app/(studio)/shared/[scope]") as typeof import("../../app/(studio)/shared/[scope]")).default;
const { renderSettings } = require("../fixtures/studio-settings") as typeof import("../fixtures/studio-settings");

function expectNoWritesOrContent() {
  for (const name of [...mockWrites, ...mockContentReads]) expect({ name, calls: mockRequests[name]!.mock.calls.length }).toEqual({ name, calls: 0 });
}

describe("Native team sharing (ENG-767 §19, Figma 100.10)", () => {
  afterEach(() => {
    cleanup();
    mockPush.mockClear();
    mockParams = {};
    for (const mock of Object.values(mockRequests)) mock.mockClear();
  });

  it("previews an invitation with who, kind, role and the phone note, never the resource name", async () => {
    renderSettings(<InboxInvitations />);
    const card = await screen.findByTestId(`invitation-${INVITE}`);
    expect(within(card).getByText("Nima invited you to a project")).toBeTruthy();
    expect(within(card).getByText("Editor")).toBeTruthy();
    expect(within(card).getByText("On your phone you can look. Edit and type on a computer.")).toBeTruthy();
    expect(screen.queryByText(/kiki|Flaky/)).toBeNull();
    expect(screen.getByTestId(`invitation-row-${GRANT}`)).toBeTruthy();
  });

  it("Accept sends one bound decision even on a double tap, then opens Shared with me", async () => {
    renderSettings(<InboxInvitations />);
    const accept = await screen.findByTestId(`invitation-accept-${INVITE}`);
    fireEvent.press(accept);
    fireEvent.press(accept);
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith({ pathname: "/(studio)/shared", params: { added: SCOPE } }));
    expect(mockRequests.acceptCollaborationInvitation).toHaveBeenCalledTimes(1);
    expect(mockRequests.acceptCollaborationInvitation).toHaveBeenCalledWith("clerk-token", SCOPE, INVITE, "7", "66666666-6666-4666-8666-666666666666");
    expectNoWritesOrContent();
  });

  it("Decline sends the decline decision and nothing opens", async () => {
    renderSettings(<InboxInvitations />);
    fireEvent.press(await screen.findByTestId(`invitation-decline-${INVITE}`));
    await waitFor(() => expect(mockRequests.declineCollaborationInvitation).toHaveBeenCalledTimes(1));
    expect(mockRequests.acceptCollaborationInvitation).not.toHaveBeenCalled();
    await act(async () => undefined);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("a failed decision shows reviewed copy, never the raw transport or Zod message (t22n P2)", async () => {
    mockRequests.acceptCollaborationInvitation!.mockRejectedValueOnce(new Error('[{"code":"invalid_type","path":["expectedRevision"]}]'));
    renderSettings(<InboxInvitations />);
    fireEvent.press(await screen.findByTestId(`invitation-accept-${INVITE}`));
    expect(await screen.findByText("Couldn't do that. Try again.")).toBeTruthy();
    expect(screen.queryByText(/invalid_type/)).toBeNull();
  });

  it("a first-open team grant offers Accept only, through the grant route", async () => {
    renderSettings(<InboxInvitations />);
    fireEvent.press(await screen.findByTestId(`invitation-row-${GRANT}`));
    expect(screen.queryByTestId(`invitation-decline-${GRANT}`)).toBeNull();
    fireEvent.press(screen.getByTestId(`invitation-accept-${GRANT}`));
    await waitFor(() => expect(mockRequests.acceptCollaborationGrant).toHaveBeenCalledWith("clerk-token", GRANT_SCOPE, GRANT));
  });

  it("Shared with me groups by owner and computer and reads a Desktop Editor as read only here", async () => {
    mockParams = { added: CHAT_SCOPE };
    renderSettings(<SharedWithMeRoute />);
    const row = await screen.findByTestId(`shared-row-${CHAT_SCOPE}`);
    expect(within(row).getByText("Flaky reconnect test")).toBeTruthy();
    expect(within(row).getByText("Editor · read only here")).toBeTruthy();
    expect(screen.getByText("Flaky reconnect test added. You can look at it here.")).toBeTruthy();
    expect(within(screen.getByTestId("shared-group-user_nima/rt_mac")).getByText("Online")).toBeTruthy();
    fireEvent.press(row);
    expect(mockPush).toHaveBeenCalledWith({ pathname: "/(studio)/shared/[scope]", params: { scope: CHAT_SCOPE, kind: "chat", title: "Flaky reconnect test", where: "Nima · Their computer" } });
    expectNoWritesOrContent();
  });

  it("opening a share without a verified read-only binding fetches no content and offers no write", async () => {
    mockParams = { scope: CHAT_SCOPE, kind: "chat", title: "Flaky reconnect test", where: "Nima · Their computer" };
    renderSettings(<SharedItemRoute />);
    expect(screen.getByTestId("shared-open-unavailable")).toBeTruthy();
    expect(screen.getByText("Read only on the phone. Reply from a computer.")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    await act(async () => undefined);
    expectNoWritesOrContent();
  });
});
