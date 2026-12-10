// @vitest-environment jsdom
import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { ChatSharingButton } from "../../packages/ui/src/chat/ChatSharingButton";
import { ChatCollaboration } from "../../packages/ui/src/collaboration/ChatCollaboration";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) { this.open = true; });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) { this.open = false; });
});

const scopeId = "10000000-0000-4000-8000-000000000001";
const chatId = "chat_one";

describe("Chat collaboration sharing", () => {
  it("opens a shared app beyond the tenth directory page", async () => {
    const appScopeId = "10000000-0000-4000-8000-000000000099";
    const app = {
      scopeId: appScopeId, runtimeId: "vps:50000000-0000-4000-8000-000000000001",
      organizationId: "org_matrix_team", authorityGeneration: 2, appId: "team-tracker",
      catalogId: "30000000-0000-4000-8000-000000000001",
      readinessId: "40000000-0000-4000-8000-000000000001",
      registrationIncarnation: "a".repeat(64), buildId: "b".repeat(64), shareRevision: "2",
      owner: { actorId: "user_owner", displayName: "Owner" },
    };
    const api = {
      get: vi.fn(async (path: string) => {
        if (path === `/api/collaboration/shared-apps/${appScopeId}`) return app;
        const cursor = new URL(path, "https://app.matrix-os.com").searchParams.get("cursor");
        const page = cursor ? Number(cursor) : 0;
        return { items: page === 10 ? [app] : [], ...(page < 10 ? { nextCursor: String(page + 1) } : {}) };
      }),
      post: vi.fn(async () => ({
        target: { kind: "shared", scopeId: appScopeId, organizationId: app.organizationId,
          appId: app.appId, catalogId: app.catalogId, buildId: app.buildId,
          name: "Team tracker", owner: app.owner, shareRevision: app.shareRevision },
        launchId: "20000000-0000-4000-8000-000000000001",
        entryUrl: `/api/collaboration/shared-apps/${appScopeId}/runtime/20000000-0000-4000-8000-000000000001/index.html`,
        expiresAt: "2026-11-05T10:05:00.000Z",
      })),
      delete: vi.fn(),
      direct: { request: vi.fn(), subscribeEvents: vi.fn(() => vi.fn()), close: vi.fn() },
    };
    render(<ChatCollaboration view={{ kind: "app", scopeId: appScopeId }} api={api as never} actorId="user_member" />);

    await waitFor(() => expect(api.post).toHaveBeenCalledWith(
      `/api/collaboration/shared-apps/${appScopeId}/launch`, expect.any(Object),
    ));
    expect(api.get).toHaveBeenCalledWith(`/api/collaboration/shared-apps/${appScopeId}`);
  });

  it("starts a pinned shared-app launch alongside the lookup and launches only once", async () => {
    // Outcome: an org link pinned to a build opens one round trip sooner.
    // Faults: serial lookup-then-launch, a second launch request for the same open,
    // and a pre-started launch rendering an app the lookup did not confirm.
    const appScopeId = "10000000-0000-4000-8000-000000000099";
    const app = {
      scopeId: appScopeId, runtimeId: "vps:50000000-0000-4000-8000-000000000001",
      organizationId: "org_matrix_team", authorityGeneration: 2, appId: "team-tracker",
      catalogId: "30000000-0000-4000-8000-000000000001",
      readinessId: "40000000-0000-4000-8000-000000000001",
      registrationIncarnation: "a".repeat(64), buildId: "b".repeat(64), shareRevision: "2",
      owner: { actorId: "user_owner", displayName: "Nima" },
    };
    const launchId = "20000000-0000-4000-8000-000000000001";
    let resolveLookup: (value: unknown) => void = () => undefined;
    const api = {
      baseUrl: "https://app.matrix-os.com",
      get: vi.fn((path: string) => {
        if (path !== `/api/collaboration/shared-apps/${appScopeId}`) throw new Error(`Unexpected request: ${path}`);
        return new Promise((resolve) => { resolveLookup = resolve; });
      }),
      post: vi.fn(async (_path: string, _body: unknown) => ({
        target: { kind: "shared", scopeId: appScopeId, organizationId: app.organizationId,
          appId: app.appId, catalogId: app.catalogId, buildId: app.buildId, name: "Team tracker",
          owner: app.owner, shareRevision: app.shareRevision },
        launchId,
        entryUrl: `/api/collaboration/shared-apps/${appScopeId}/runtime/${launchId}/index.html`,
        expiresAt: "2026-11-05T10:05:00.000Z",
      })),
      delete: vi.fn(),
      direct: { request: vi.fn(async () => ({ result: {}, revision: "1" })), subscribeEvents: vi.fn(() => vi.fn()), close: vi.fn() },
    };
    render(<ChatCollaboration view={{ kind: "app", scopeId: appScopeId,
      expectedBuildId: app.buildId, expectedShareRevision: app.shareRevision }} api={api} actorId="user_member" />);

    await waitFor(() => expect(api.post).toHaveBeenCalledWith(`/api/collaboration/shared-apps/${appScopeId}/launch`, {
      clientRequestId: expect.any(String), expectedBuildId: app.buildId, expectedShareRevision: app.shareRevision,
    }));
    expect(screen.queryByTitle("Team tracker shared by Nima")).toBeNull();
    await act(async () => { resolveLookup(app); });

    expect(await screen.findByTitle("Team tracker shared by Nima")).toBeVisible();
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it("does not render a pre-started launch when the lookup says the app is not shared", async () => {
    const appScopeId = "10000000-0000-4000-8000-000000000099";
    const { CollaborationDirectError } = await import("../../packages/ui/src/collaboration/direct-client");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const api = {
      baseUrl: "https://app.matrix-os.com",
      get: vi.fn(async () => { throw new CollaborationDirectError("not_found"); }),
      post: vi.fn(async () => { throw new CollaborationDirectError("denied"); }),
      delete: vi.fn(),
      direct: { request: vi.fn(), subscribeEvents: vi.fn(() => vi.fn()), close: vi.fn() },
    };
    render(<ChatCollaboration view={{ kind: "app", scopeId: appScopeId,
      expectedBuildId: "b".repeat(64), expectedShareRevision: "2" }} api={api} actorId="user_member" />);
    expect(await screen.findByText("Shared app unavailable")).toBeVisible();
  });

  it("keeps app discovery out of Chat because shared apps belong in the launcher", async () => {
    const appScopeId = "10000000-0000-4000-8000-000000000099";
    const app = {
      scopeId: appScopeId,
      runtimeId: "vps:50000000-0000-4000-8000-000000000001",
      organizationId: "org_matrix_team",
      authorityGeneration: 2,
      appId: "team-tracker",
      catalogId: "30000000-0000-4000-8000-000000000001",
      readinessId: "40000000-0000-4000-8000-000000000001",
      registrationIncarnation: "a".repeat(64),
      buildId: "b".repeat(64),
      shareRevision: "2",
      owner: { actorId: "user_owner", displayName: "Nima" },
    };
    const api = {
      baseUrl: "https://app.matrix-os.com",
      get: vi.fn(async (path: string) => path.startsWith("/api/collaboration/shared-apps")
        ? { items: [app], nextCursor: "next-app-page" }
        : { items: [] }),
      post: vi.fn(), delete: vi.fn(),
    };
    const openApp = vi.fn();
    render(<ChatCollaboration view={{ kind: "home" }} api={api} actorId="user_member" openApp={openApp} />);

    await waitFor(() => expect(api.get).toHaveBeenCalledWith("/api/collaboration/shared"));
    expect(screen.queryByText("Team tracker")).toBeNull();
    expect(screen.queryByRole("button", { name: "Open app" })).toBeNull();
    expect(api.get.mock.calls.some(([path]) => path.startsWith("/api/collaboration/shared-apps"))).toBe(false);
  });

  it("recovers when browser history replaces stale pins for the same shared app scope", async () => {
    const appScopeId = "10000000-0000-4000-8000-000000000099";
    const app = {
      scopeId: appScopeId,
      runtimeId: "vps:50000000-0000-4000-8000-000000000001",
      organizationId: "org_matrix_team",
      authorityGeneration: 2,
      appId: "team-tracker",
      catalogId: "30000000-0000-4000-8000-000000000001",
      readinessId: "40000000-0000-4000-8000-000000000001",
      registrationIncarnation: "a".repeat(64),
      buildId: "b".repeat(64),
      shareRevision: "2",
      owner: { actorId: "user_owner", displayName: "Nima" },
    };
    const launchId = "20000000-0000-4000-8000-000000000001";
    const api = {
      baseUrl: "https://app.matrix-os.com",
      get: vi.fn(async (path: string) => {
        if (path === `/api/collaboration/shared-apps/${appScopeId}`) return app;
        throw new Error(`Unexpected shared app request: ${path}`);
      }),
      post: vi.fn(async () => ({
        target: { kind: "shared", scopeId: appScopeId, organizationId: app.organizationId,
          appId: app.appId, catalogId: app.catalogId, buildId: app.buildId, name: "Team tracker",
          owner: app.owner, shareRevision: app.shareRevision },
        launchId,
        entryUrl: `/api/collaboration/shared-apps/${appScopeId}/runtime/${launchId}/index.html`,
        expiresAt: "2026-11-05T10:05:00.000Z",
      })),
      delete: vi.fn(),
      direct: {
        request: vi.fn(async () => ({ result: {}, revision: "1" })),
        subscribeEvents: vi.fn(() => vi.fn()),
        close: vi.fn(),
      },
    };
    const view = render(<ChatCollaboration view={{ kind: "app", scopeId: appScopeId,
      expectedBuildId: "c".repeat(64), expectedShareRevision: "1" }} api={api} actorId="user_member" />);
    expect(await screen.findByText("Shared app unavailable")).toBeVisible();

    view.rerender(<ChatCollaboration view={{ kind: "app", scopeId: appScopeId,
      expectedBuildId: app.buildId, expectedShareRevision: app.shareRevision }} api={api} actorId="user_member" />);

    expect(await screen.findByTitle("Team tracker shared by Nima")).toBeVisible();
  });

  it("shows an accepted organization project once when inbox and shared discovery overlap", async () => {
    const projectScopeId = "10000000-0000-4000-8000-000000000100";
    const projectScope = {
      id: projectScopeId, ownerId: "user_owner", kind: "project", resourceId: "project_duplicate",
      membershipMode: "direct", lifecycle: "shared", revision: "1", authEpoch: "1",
      authorityGeneration: "1", role: "editor",
      capabilities: { read: true, discuss: true, manageMembers: false, requestAi: false,
        observeTerminal: false, controlTerminal: false, stopTerminal: false },
    } as const;
    const discoveredProject = {
      scopeId: projectScopeId, runtimeId: "runtime_owner", ownerId: "user_owner",
      kind: "project" as const, authorityGeneration: 1, status: "accepted" as const,
      organizationId: "org_matrix_team", resource: {
        scope: projectScope,
        project: { id: "project_duplicate", scopeId: projectScopeId, status: "active", resources: [] },
        overview: { projectId: "project_duplicate", scopeId: projectScopeId,
          name: "One organization project", status: "active", chats: [] },
      },
    };
    const api = { baseUrl: "https://app.matrix-os.com",
      get: vi.fn(async () => ({ items: [discoveredProject] })),
      post: vi.fn(), delete: vi.fn(),
    };

    render(<ChatCollaboration view={{ kind: "home" }} api={api} actorId="user_editor" />);

    expect(await screen.findAllByText("One organization project")).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Open project" })).toHaveLength(1);
  });

  it("can reserve accepted shared projects for the Chats rail while keeping project invitations visible", async () => {
    const projectScopeId = "10000000-0000-4000-8000-000000000101";
    const projectInvitationId = "30000000-0000-4000-8000-000000000101";
    const projectScope = {
      id: projectScopeId, ownerId: "user_owner", kind: "project", resourceId: "project_shared",
      membershipMode: "direct", lifecycle: "shared", revision: "1", authEpoch: "1",
      authorityGeneration: "1", role: "editor",
      capabilities: { read: true, discuss: true, manageMembers: false, requestAi: false,
        observeTerminal: false, controlTerminal: false, stopTerminal: false },
    } as const;
    const projectInvitation = {
      id: projectInvitationId, scopeId: projectScopeId,
      owner: { actorId: "user_owner", displayName: "Nima" },
      target: { actorId: "user_editor", displayName: "Ada" }, scopeKind: "project" as const,
      role: "editor" as const, status: "pending" as const,
      expiresAt: "2026-10-12T12:00:00.000Z", revision: "1",
    };
    const api = {
      baseUrl: "https://app.matrix-os.com",
      get: vi.fn(async (path: string) => path.endsWith("/inbox")
        ? { items: [{ scopeId: projectScopeId, runtimeId: "runtime_owner", ownerId: "user_owner",
          kind: "project", authorityGeneration: 1, status: "invited", invitationId: projectInvitationId,
          resource: projectInvitation }] }
        : { items: [{ scopeId: projectScopeId, runtimeId: "runtime_owner", ownerId: "user_owner",
          kind: "project", authorityGeneration: 1, status: "accepted", resource: {
            scope: projectScope,
            project: { id: "project_shared", scopeId: projectScopeId, status: "active", resources: [] },
            overview: { projectId: "project_shared", scopeId: projectScopeId, name: "Rail only project",
              status: "active", chats: [] },
          } }] }),
      post: vi.fn(), delete: vi.fn(),
    };

    render(<ChatCollaboration view={{ kind: "home" }} api={api} actorId="user_editor" hideAcceptedProjects />);

    expect(await screen.findByText("Nima invited you")).toBeVisible();
    expect(screen.getByText(/Accepted projects live in the Projects rail/)).toBeVisible();
    expect(screen.queryByText("Rail only project")).toBeNull();
    expect(screen.queryByRole("button", { name: "Open project" })).toBeNull();
  });

  it("keeps an accepted project visible when the Projects rail has no overview", async () => {
    const projectScopeId = "10000000-0000-4000-8000-000000000102";
    const projectScope = {
      id: projectScopeId, ownerId: "user_owner", kind: "project", resourceId: "project_without_overview",
      membershipMode: "direct", lifecycle: "shared", revision: "1", authEpoch: "1",
      authorityGeneration: "1", role: "editor",
      capabilities: { read: true, discuss: true, manageMembers: false, requestAi: false,
        observeTerminal: false, controlTerminal: false, stopTerminal: false },
    } as const;
    const api = {
      baseUrl: "https://app.matrix-os.com",
      get: vi.fn(async (path: string) => path.endsWith("/inbox") ? { items: [] } : { items: [{
        scopeId: projectScopeId, runtimeId: "runtime_owner", ownerId: "user_owner",
        kind: "project", authorityGeneration: 1, status: "accepted", resource: {
          scope: projectScope,
          project: { id: "project_without_overview", scopeId: projectScopeId, status: "active", resources: [] },
        },
      }] }),
      post: vi.fn(), delete: vi.fn(),
    };
    const openProject = vi.fn();

    render(<ChatCollaboration view={{ kind: "home" }} api={api} actorId="user_editor"
      hideAcceptedProjects openProject={openProject} />);

    expect(await screen.findByText("Shared project")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Open project" }));
    expect(openProject).toHaveBeenCalledWith(projectScopeId);
  });

  it("opens the frozen snapshot preview directly and never offers new live collaboration", async () => {
    const api = { baseUrl: "https://gateway.test", get: vi.fn(async (path: string) => path.endsWith("/preview")
      ? { title: "Launch plan", revision: 1, fingerprint: "a".repeat(64), messages: [{ role: "user", text: "Hello" }] }
      : { shares: [] }), post: vi.fn(), delete: vi.fn() };
    render(<ChatSharingButton api={api} chatId={chatId}
      handle="owner" runtimeSlot="primary" platformHost="https://app.matrix-os.com" copyText={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    const dialog = await screen.findByRole("dialog", { name: "Share Chat" });
    expect((dialog.firstElementChild as HTMLElement).style.background).toContain("--bg-surface");
    expect(screen.getByRole("region", { name: "Share preview" })).toHaveTextContent("Hello");
    expect(api.get).toHaveBeenCalledWith(`/api/chats/${chatId}/shares/preview`);
    expect(screen.queryByRole("button", { name: "Share snapshot" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Invite collaborators" })).toBeNull();
    expect(screen.queryByText(/ongoing Chat/i)).toBeNull();
    expect(api.post).not.toHaveBeenCalled();
  });

  it("shows a retryable error instead of a live-sharing choice when snapshot preview fails", async () => {
    const api = { baseUrl: "https://gateway.test", get: vi.fn(async () => { throw new Error("offline"); }), post: vi.fn(), delete: vi.fn() };
    render(<ChatSharingButton api={api} chatId={chatId}
      handle="owner" runtimeSlot="primary" platformHost="https://app.matrix-os.com" copyText={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Sharing unavailable. Try again.");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Share" })).toBeEnabled();
  });

  it("keeps an organization-pending card visible and opens nothing until its grant is accepted", async () => {
    // grantId is required by the strict organization_pending schema, and dropping it does not fail
    // loudly: the whole discovery response is rejected and this card becomes a generic error card.
    const api = { baseUrl: "https://gateway.test", get: vi.fn(async (path: string) => path.endsWith("/inbox")
      ? { items: [{ scopeId, runtimeId: "runtime_owner", ownerId: "user_owner", kind: "chat", authorityGeneration: 1,
        status: "organization_pending", organizationId: "org_matrix_team",
        grantId: "20000000-0000-4000-8000-000000000402" }] }
      : { items: [] }), post: vi.fn(), delete: vi.fn() };
    const openChat = vi.fn();
    render(<ChatCollaboration view={{ kind: "home" }} api={api} actorId="user_editor" openChat={openChat} />);
    expect(await screen.findByText("Shared with you")).toBeVisible();
    expect(screen.getByText(/opens when you join/i)).toBeVisible();
    // A pending directory pointer is not authority to open content, so the card offers
    // acceptance and nothing navigates until the member asks for it.
    expect(screen.getByRole("button", { name: "Open" })).toBeEnabled();
    expect(openChat).not.toHaveBeenCalled();
    expect(api.post).not.toHaveBeenCalled();
  });

  it("tells a lapsed sign-in apart from ended access and an offline home", async () => {
    const shared = (id: string, home: "offline" | "denied" | "unauthenticated") => ({
      scopeId: id, runtimeId: "runtime_owner", ownerId: "user_owner", kind: "chat", authorityGeneration: 1, status: "accepted", home,
    });
    const api = { baseUrl: "https://gateway.test", get: vi.fn(async (path: string) => path.endsWith("/shared")
      ? { items: [
        shared("10000000-0000-4000-8000-000000000011", "unauthenticated"),
        shared("10000000-0000-4000-8000-000000000012", "denied"),
        shared("10000000-0000-4000-8000-000000000013", "offline"),
      ] }
      : { items: [] }), post: vi.fn(), delete: vi.fn() };
    render(<ChatCollaboration view={{ kind: "home" }} api={api} actorId="user_editor" />);
    expect(await screen.findByText("Sign in again to open this share.")).toBeVisible();
    expect(screen.getByText("Access is no longer available.")).toBeVisible();
    expect(screen.getByText("The owner's computer is offline. Try again later.")).toBeVisible();
  });

  it("shows an authenticated invitation inbox and accepts into the shared Chat", async () => {
    const invitationId = "30000000-0000-4000-8000-000000000001";
    const invitation = {
      id: invitationId, scopeId, owner: { actorId: "user_owner", displayName: "Nima" },
      target: { actorId: "user_editor", displayName: "Ada" }, scopeKind: "chat" as const,
      role: "editor" as const, status: "pending" as const,
      expiresAt: "2026-09-14T12:00:00.000Z", revision: "2",
    };
    const api = {
      baseUrl: "https://app.matrix-os.com",
      get: vi.fn(async (path: string) => path.endsWith("/inbox")
        ? { items: [{ scopeId, runtimeId: "runtime_owner", ownerId: "user_owner", kind: "chat", authorityGeneration: 1, status: "invited", invitationId, resource: invitation }] }
        : path.endsWith("/shared") ? { items: [] } : invitation),
      post: vi.fn(async () => ({ scopeId, actorId: "user_editor", status: "accepted", revision: "2" })),
      delete: vi.fn(),
    };
    const openInvitation = vi.fn();
    const openChat = vi.fn();
    const { rerender } = render(<ChatCollaboration view={{ kind: "home" }} api={api} actorId="user_editor"
      openInvitation={openInvitation} openChat={openChat} />);
    expect(await screen.findByText("Nima invited you")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(openInvitation).toHaveBeenCalledWith(invitationId);

    rerender(<ChatCollaboration view={{ kind: "invitation", invitationId }} api={api} actorId="user_editor"
      openInvitation={openInvitation} openChat={openChat} />);
    expect(await screen.findByRole("heading", { name: "Join this shared Chat?" })).toBeVisible();
    expect(screen.getByText(/does not include its project/i)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Accept invitation" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(
      `/api/collaboration/invitations/${invitationId}/accept`,
      expect.objectContaining({ expectedRevision: "2" }),
    ));
    expect(openChat).toHaveBeenCalledWith(scopeId);
  });

  it("declines a deep-linked invitation without authenticating a live session", async () => {
    const invitationId = "30000000-0000-4000-8000-000000000001";
    const invitation = {
      id: invitationId, scopeId, owner: { actorId: "user_owner", displayName: "Nima" },
      target: { actorId: "user_editor", displayName: "Ada" }, scopeKind: "chat" as const,
      role: "editor" as const, status: "pending" as const,
      expiresAt: "2026-09-19T12:00:00.000Z", revision: "2",
    };
    const api = {
      baseUrl: "https://app.matrix-os.com",
      get: vi.fn(async () => invitation),
      post: vi.fn(async () => ({
        scopeId, actorId: "user_editor", status: "revoked", scopeRevision: 3, memberRevision: 3,
      })),
      delete: vi.fn(),
    };
    render(<ChatCollaboration view={{ kind: "invitation", invitationId }} api={api} actorId="user_editor" />);

    fireEvent.click(await screen.findByRole("button", { name: "Decline invitation" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(
      `/api/collaboration/invitations/${invitationId}/decline`,
      expect.objectContaining({ expectedRevision: "2" }),
    ));
    expect(await screen.findByRole("status")).toHaveTextContent("Invitation declined");
  });

  it("loads additional opaque discovery pages without replacing the first page", async () => {
    const invitation = (index: number, ownerName: string) => ({
      id: `30000000-0000-4000-8000-${index.toString().padStart(12, "0")}`,
      scopeId: `10000000-0000-4000-8000-${index.toString().padStart(12, "0")}`,
      owner: { actorId: `user_owner_${index}`, displayName: ownerName },
      target: { actorId: "user_editor", displayName: "Ada" },
      scopeKind: "chat" as const,
      role: "editor" as const,
      status: "pending" as const,
      expiresAt: "2026-09-14T12:00:00.000Z",
      revision: "1",
    });
    const first = invitation(1, "Owner One");
    const second = invitation(2, "Owner Two");
    const item = (resource: ReturnType<typeof invitation>) => ({
      scopeId: resource.scopeId,
      runtimeId: "runtime_owner",
      ownerId: resource.owner.actorId,
      kind: "chat" as const,
      authorityGeneration: 1,
      status: "invited" as const,
      invitationId: resource.id,
      resource,
    });
    const api = {
      baseUrl: "https://app.matrix-os.com",
      get: vi.fn(async (path: string) => path === "/api/collaboration/inbox"
        ? { items: [item(first)], nextCursor: "opaque-inbox-page" }
        : path.includes("cursor=opaque-inbox-page")
          ? { items: [item(second)] }
          : { items: [] }),
      post: vi.fn(), delete: vi.fn(),
    };
    render(<ChatCollaboration view={{ kind: "home" }} api={api} actorId="user_editor" />);
    expect(await screen.findByText("Owner One invited you")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Load more shared items" }));
    expect(await screen.findByText("Owner Two invited you")).toBeVisible();
    expect(screen.getByText("Owner One invited you")).toBeVisible();
  });

  it("opens accepted terminal discovery in the shared terminal surface", async () => {
    const terminalScope = {
      id: scopeId, ownerId: "user_owner", kind: "terminal" as const, resourceId: "terminal_release",
      membershipMode: "direct" as const, lifecycle: "shared" as const, revision: "1", authEpoch: "1",
      authorityGeneration: "1", role: "viewer" as const,
      capabilities: { read: true, discuss: false, manageMembers: false, requestAi: false,
        observeTerminal: true, controlTerminal: false, stopTerminal: false },
    };
    const terminal = {
      id: "terminal_release", scopeId, incarnation: `terminal-${"a".repeat(32)}`,
      executionGeneration: "4", status: "active" as const,
      createdBy: { actorId: "user_owner", displayName: "Nima" }, createdAt: "2026-09-11T12:00:00.000Z",
    };
    const api = {
      baseUrl: "https://app.matrix-os.com",
      get: vi.fn(async (path: string) => path.endsWith("/inbox") ? { items: [] } : path.endsWith("/shared")
        ? { items: [{ scopeId, runtimeId: "runtime_owner", ownerId: "user_owner", kind: "terminal",
          authorityGeneration: 1, status: "accepted", resource: { scope: terminalScope, terminal } }] }
        : path.endsWith(`/scopes/${scopeId}`) ? terminalScope : terminal),
      post: vi.fn(), delete: vi.fn(),
      subscribeTerminal: vi.fn(() => () => undefined),
    };
    const openTerminal = vi.fn();
    const { rerender } = render(<ChatCollaboration view={{ kind: "home" }} api={api} actorId="user_viewer"
      openTerminal={openTerminal} />);
    expect(await screen.findByText("terminal_release")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Open terminal" }));
    expect(openTerminal).toHaveBeenCalledWith(scopeId);

    rerender(<ChatCollaboration view={{ kind: "terminal", scopeId }} api={api} actorId="user_viewer"
      openTerminal={openTerminal} />);
    expect(await screen.findByText("Watching only")).toBeVisible();
  });

  it("opens an accepted whole project by name with its Chats and live role state", async () => {
    const projectScope = {
      id: scopeId, ownerId: "user_owner", kind: "project" as const, resourceId: "proj_launch",
      membershipMode: "direct" as const, lifecycle: "shared" as const, revision: "5", authEpoch: "2",
      authorityGeneration: "2", role: "viewer" as const,
      capabilities: { read: true, discuss: false, manageMembers: false, requestAi: false,
        observeTerminal: false, controlTerminal: false, stopTerminal: false },
    };
    const project = {
      id: "proj_launch", scopeId, status: "active" as const,
      resources: [{ kind: "chat" as const, id: "chat_launch", revision: "4", readiness: "ready" as const }],
    };
    const chatScope = "10000000-0000-4000-8000-0000000000c1";
    const overview = {
      projectId: "proj_launch", scopeId, name: "Launch", status: "active" as const,
      chats: [{ scopeId: chatScope, chatId: "chat_launch", title: "Launch checklist", updatedAt: "2026-10-03T12:00:00.000Z" }],
    };
    let currentProjectScope = { ...projectScope, role: projectScope.role as "owner" | "editor" | "viewer" };
    let refreshProject = () => undefined;
    let revokeProject = () => undefined;
    const api = {
      baseUrl: "https://app.matrix-os.com",
      get: vi.fn(async (path: string) => path.endsWith("/inbox") ? { items: [] } : path.endsWith("/shared")
        ? { items: [{ scopeId, runtimeId: "runtime_owner", ownerId: "user_owner", kind: "project",
          authorityGeneration: 2, status: "accepted", resource: { scope: projectScope, project, overview } }] }
        : path.endsWith("/project/overview") ? overview
          : path.endsWith(`/scopes/${scopeId}`) ? currentProjectScope : project),
      post: vi.fn(), delete: vi.fn(),
      subscribe: vi.fn((_scopeId: string, onEvent: () => void, onUnavailable: () => void) => {
        refreshProject = onEvent;
        revokeProject = onUnavailable;
        return () => undefined;
      }),
    };
    const openProject = vi.fn();
    const openChat = vi.fn();
    const { rerender } = render(<ChatCollaboration view={{ kind: "home" }} api={api} actorId="user_viewer"
      openProject={openProject} />);
    expect(await screen.findByText("Launch")).toBeVisible();
    expect(screen.queryByText("proj_launch")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open project" }));
    expect(openProject).toHaveBeenCalledWith(scopeId);

    rerender(<ChatCollaboration view={{ kind: "project", scopeId }} api={api} actorId="user_viewer"
      openProject={openProject} openChat={openChat} />);
    expect(await screen.findByRole("heading", { name: "Launch" })).toBeVisible();
    expect(screen.queryByText("proj_launch")).toBeNull();
    expect(screen.getByText(/Organization-wide project access/i)).toBeVisible();
    expect(screen.queryByText(/Viewer|Editor|read only|can edit/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Launch checklist/ }));
    expect(openChat).toHaveBeenCalledWith(chatScope, "chat_launch", "Launch checklist");
    currentProjectScope = {
      ...projectScope,
      revision: "6",
      role: "editor",
      capabilities: { ...projectScope.capabilities, discuss: true },
    };
    await act(async () => refreshProject());
    expect(await screen.findByText(/Organization-wide project access/i)).toBeVisible();
    expect(screen.queryByText(/Viewer|Editor|read only|can edit/i)).toBeNull();
    act(() => revokeProject());
    expect(await screen.findByText("Shared project unavailable")).toBeVisible();
    expect(screen.queryByText("Launch checklist")).toBeNull();
  });

  it("shows an empty shared project as onboarding, and refuses an overview for another project", async () => {
    const scope = {
      id: scopeId, ownerId: "user_owner", kind: "project" as const, resourceId: "proj_empty",
      membershipMode: "direct" as const, lifecycle: "shared" as const, revision: "1", authEpoch: "1",
      authorityGeneration: "1", role: "editor" as const,
      capabilities: { read: true, discuss: true, manageMembers: false, requestAi: false,
        observeTerminal: false, controlTerminal: false, stopTerminal: false },
    };
    let overview = { projectId: "proj_empty", scopeId, name: "Empty", status: "active" as const, chats: [] as never[] };
    const api = {
      baseUrl: "https://app.matrix-os.com",
      get: vi.fn(async (path: string) => path.endsWith("/project/overview") ? overview : scope),
      post: vi.fn(), delete: vi.fn(),
    };
    const { unmount } = render(<ChatCollaboration view={{ kind: "project", scopeId }} api={api} actorId="user_editor" />);
    expect(await screen.findByText("No Chats yet")).toBeVisible();
    unmount();
    overview = { ...overview, projectId: "proj_other" };
    render(<ChatCollaboration view={{ kind: "project", scopeId }} api={api} actorId="user_editor" />);
    expect(await screen.findByText("Shared project unavailable")).toBeVisible();
  });

  it("renders attributed canonical history in the ordinary shared Chat surface", async () => {
    const scope = {
      id: scopeId, ownerId: "user_owner", kind: "chat" as const, resourceId: chatId,
      membershipMode: "direct" as const, lifecycle: "shared" as const, revision: "1", authEpoch: "1",
      authorityGeneration: "1", role: "editor" as const,
      capabilities: { read: true, discuss: true, manageMembers: false, requestAi: false },
    };
    let refresh = () => undefined;
    const api = {
      baseUrl: "https://app.matrix-os.com",
      get: vi.fn(async (path: string) => {
        if (path.endsWith("/chat/messages?after=0&limit=100")) return { messages: [{
          id: "msg_one", chatId, sequence: "1", role: "user", state: "committed", purpose: "ai_request",
          actor: { actorId: "user_owner", displayName: "Nima" }, parts: [{ type: "text", text: "**Welcome**" }],
          createdAt: "2026-09-07T12:00:00.000Z",
        }] };
        if (path.endsWith("/chat")) return { id: chatId, scopeId, title: "Launch plan", lifecycle: "active", revision: "1", messageCount: "1" };
        if (path.endsWith("/user-state")) return { readThroughSeq: "0", pinned: false, muted: false };
        return scope;
      }),
      post: vi.fn(),
      patch: vi.fn(async () => ({ readThroughSeq: "1", pinned: false, muted: false })),
      delete: vi.fn(),
      subscribe: vi.fn((_scopeId: string, onEvent: () => void) => {
        refresh = onEvent;
        return () => undefined;
      }),
    };
    render(<ChatCollaboration view={{ kind: "chat", scopeId }} api={api}
      actorId="user_editor" runtimeId="runtime_owner" />);
    expect(await screen.findByText("Nima")).toBeVisible();
    expect(screen.getByText("**Welcome**")).toBeVisible();
    expect(screen.getByText("Asked the agent")).toBeVisible();
    expect(await screen.findByLabelText("Message Chat")).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Ask the agent" })).toBeNull();
    const requestsBeforeRefresh = api.get.mock.calls.length;
    await act(async () => { await refresh(); });
    expect(api.get.mock.calls.length).toBeGreaterThan(requestsBeforeRefresh);
    expect(screen.getByText("**Welcome**")).toBeVisible();
  });

  it("does not let an older scope load overwrite a newly selected Chat", async () => {
    const oldScopeId = "10000000-0000-4000-8000-000000000010";
    const nextScopeId = "10000000-0000-4000-8000-000000000011";
    const scopeFor = (id: string, resourceId: string) => ({
      id, ownerId: "user_owner", kind: "chat" as const, resourceId,
      membershipMode: "direct" as const, lifecycle: "shared" as const, revision: "1", authEpoch: "1",
      authorityGeneration: "1", role: "editor" as const,
      capabilities: { read: true, discuss: true, manageMembers: false, requestAi: false },
    });
    let resolveOldScope!: (value: unknown) => void;
    const api = {
      baseUrl: "https://app.matrix-os.com",
      get: vi.fn(async (path: string) => {
        const isOld = path.includes(oldScopeId);
        if (isOld && path.endsWith(oldScopeId)) {
          return new Promise<unknown>((resolve) => { resolveOldScope = resolve; });
        }
        if (path.includes("/chat/messages")) return { messages: [] };
        if (path.endsWith("/chat")) {
          return { id: isOld ? "chat_old" : "chat_next", scopeId: isOld ? oldScopeId : nextScopeId,
            title: isOld ? "Old Chat" : "New Chat", lifecycle: "active", revision: "1", messageCount: "0" };
        }
        return scopeFor(nextScopeId, "chat_next");
      }),
      post: vi.fn(), delete: vi.fn(),
    };
    const onMetadata = vi.fn();
    const { rerender } = render(<ChatCollaboration view={{ kind: "chat", scopeId: oldScopeId }} api={api}
      actorId="user_editor" runtimeId="runtime_owner" onChatMetadata={onMetadata} />);
    await waitFor(() => expect(resolveOldScope).toBeTypeOf("function"));
    rerender(<ChatCollaboration view={{ kind: "chat", scopeId: nextScopeId }} api={api}
      actorId="user_editor" runtimeId="runtime_owner" onChatMetadata={onMetadata} />);
    await waitFor(() => expect(onMetadata).toHaveBeenLastCalledWith({ title: "New Chat", role: "editor" }));
    await act(async () => { resolveOldScope(scopeFor(oldScopeId, "chat_old")); });
    expect(onMetadata).toHaveBeenLastCalledWith({ title: "New Chat", role: "editor" });
  });

  it("does not let a stale history page overwrite a newer canonical refresh", async () => {
    const scope = {
      id: scopeId, ownerId: "user_owner", kind: "chat" as const, resourceId: chatId,
      membershipMode: "direct" as const, lifecycle: "shared" as const, revision: "1", authEpoch: "1",
      authorityGeneration: "1", role: "viewer" as const,
      capabilities: { read: true, discuss: false, manageMembers: false, requestAi: false },
    };
    const message = (sequence: number) => ({
      id: `msg_${sequence}`, chatId, sequence: String(sequence), role: "user" as const,
      state: "committed" as const, purpose: "ai_request" as const,
      actor: { actorId: "user_owner", displayName: "Nima" }, parts: [{ type: "text" as const, text: `Message ${sequence}` }],
      createdAt: "2026-09-07T12:00:00.000Z",
    });
    let refresh = () => undefined;
    let refreshing = false;
    let resolvePage!: (value: unknown) => void;
    const api = {
      baseUrl: "https://app.matrix-os.com",
      get: vi.fn(async (path: string) => {
        if (path.endsWith("after=1&limit=100")) return new Promise<unknown>((resolve) => { resolvePage = resolve; });
        if (path.endsWith("after=0&limit=100")) return { messages: refreshing ? [message(1), message(2), message(3)] : [message(1)] };
        if (path.endsWith("/chat")) return { id: chatId, scopeId, title: "Race-safe Chat", lifecycle: "active", revision: "1", messageCount: refreshing ? "3" : "2" };
        return scope;
      }),
      post: vi.fn(), delete: vi.fn(),
      subscribe: vi.fn((_scopeId: string, onEvent: () => void) => {
        refresh = onEvent;
        return () => undefined;
      }),
    };
    render(<ChatCollaboration view={{ kind: "chat", scopeId }} api={api} actorId="user_viewer" />);
    fireEvent.click(await screen.findByRole("button", { name: "Load more messages" }));
    await waitFor(() => expect(resolvePage).toBeTypeOf("function"));
    refreshing = true;
    // Settle both requests before React commits the refreshed state. This
    // exposes stale-page overwrites without relying on CI scheduling.
    await act(async () => {
      await refresh();
      resolvePage({ messages: [message(2)] });
    });
    expect(screen.getByText("Message 3")).toBeVisible();
  });

  it("reenables history pagination when a canonical refresh fails", async () => {
    const scope = {
      id: scopeId, ownerId: "user_owner", kind: "chat", resourceId: chatId,
      membershipMode: "direct", lifecycle: "shared", revision: "1", authEpoch: "1",
      authorityGeneration: "1", role: "viewer",
      capabilities: { read: true, discuss: false, manageMembers: false, requestAi: false },
    };
    const message = (sequence: number) => ({
      id: `msg_${sequence}`, chatId, sequence: String(sequence), role: "user", state: "committed", purpose: "ai_request",
      actor: { actorId: "user_owner", displayName: "Nima" }, parts: [{ type: "text", text: `Message ${sequence}` }],
      createdAt: "2026-09-07T12:00:00.000Z",
    });
    let refresh!: () => Promise<void>;
    let resolvePage!: (value: unknown) => void;
    let failRefresh = false;
    const api = {
      baseUrl: "https://app.matrix-os.com",
      get: vi.fn(async (path: string) => {
        if (path.endsWith("after=1&limit=100")) {
          return new Promise((resolve) => { resolvePage = resolve; });
        }
        if (failRefresh && path.endsWith("/chat")) throw new Error("refresh unavailable");
        if (path.endsWith("after=0&limit=100")) return { messages: [message(1)] };
        if (path.endsWith("/chat")) {
          return { id: chatId, scopeId, title: "Recoverable pagination", lifecycle: "active", revision: "1", messageCount: "2" };
        }
        return scope;
      }),
      post: vi.fn(), delete: vi.fn(),
      subscribe: vi.fn((_scopeId: string, onEvent: () => Promise<void>) => {
        refresh = onEvent;
        return () => undefined;
      }),
    };
    render(<ChatCollaboration view={{ kind: "chat", scopeId }} api={api} actorId="user_viewer" />);
    const loadMore = await screen.findByRole("button", { name: "Load more messages" });
    fireEvent.click(loadMore);
    await waitFor(() => expect(resolvePage).toBeTypeOf("function"));
    expect(loadMore).toBeDisabled();

    failRefresh = true;
    await act(async () => { await expect(refresh()).rejects.toThrow("refresh unavailable"); });
    await act(async () => { resolvePage({ messages: [message(2)] }); });

    expect(screen.getByRole("button", { name: "Load more messages" })).toBeEnabled();
    expect(screen.queryByText("Message 2")).toBeNull();
  });

  it("ignores an older realtime refresh that finishes after a newer refresh", async () => {
    const scope = {
      id: scopeId, ownerId: "user_owner", kind: "chat", resourceId: chatId,
      membershipMode: "direct", lifecycle: "shared", revision: "1", authEpoch: "1",
      authorityGeneration: "1", role: "editor",
      capabilities: { read: true, discuss: true, manageMembers: false, requestAi: false },
    };
    const message = (text: string) => ({
      id: "msg_1", chatId, sequence: "1", role: "user", state: "committed", purpose: "ai_request",
      actor: { actorId: "user_owner", displayName: "Nima" }, parts: [{ type: "text", text }],
      createdAt: "2026-09-07T12:00:00.000Z",
    });
    let refresh!: () => Promise<void>;
    let resolveOlder!: (value: unknown) => void;
    let reads = 0;
    const api = {
      baseUrl: "https://app.matrix-os.com",
      get: vi.fn(async (path: string) => {
        if (path.includes("/messages?")) {
          reads += 1;
          if (reads === 2) return new Promise((resolve) => { resolveOlder = resolve; });
          return { messages: [message(reads === 1 ? "Initial message" : "Newest message")] };
        }
        if (path.endsWith("/chat")) return { id: chatId, scopeId, title: "Refresh race", lifecycle: "active", revision: "1", messageCount: "1" };
        return scope;
      }),
      post: vi.fn(), delete: vi.fn(),
      subscribe: vi.fn((_scopeId: string, onEvent: () => Promise<void>) => {
        refresh = onEvent;
        return () => undefined;
      }),
    };
    render(<ChatCollaboration view={{ kind: "chat", scopeId }} api={api} actorId="user_editor" />);
    expect(await screen.findByText("Initial message")).toBeVisible();
    let olderRefresh!: Promise<void>;
    act(() => { olderRefresh = refresh(); });
    const olderSettled = olderRefresh.then(() => null, (error: unknown) => error);
    await waitFor(() => expect(resolveOlder).toBeTypeOf("function"));
    await act(async () => { await refresh(); });
    expect(screen.getByText("Newest message")).toBeVisible();
    await act(async () => {
      resolveOlder({ messages: [message("Stale message")] });
      await Promise.resolve();
      await Promise.resolve();
      expect(await olderSettled).toBeInstanceOf(Error);
    });
    expect(screen.getByText("Newest message")).toBeVisible();
    expect(screen.queryByText("Stale message")).toBeNull();
  });

  it("keeps a newer recovery visible when it supersedes the refresh after send", async () => {
    const scope = {
      id: scopeId, ownerId: "user_owner", kind: "chat", resourceId: chatId,
      membershipMode: "direct", lifecycle: "shared", revision: "1", authEpoch: "1",
      authorityGeneration: "1", role: "editor",
      capabilities: { read: true, discuss: true, manageMembers: false, requestAi: false },
    };
    const message = (text: string) => ({
      id: "msg_1", chatId, sequence: "1", role: "user", state: "committed", purpose: "ai_request",
      actor: { actorId: "user_owner", displayName: "Nima" }, parts: [{ type: "text", text }],
      createdAt: "2026-09-07T12:00:00.000Z",
    });
    let refresh!: () => Promise<void>;
    let resolveSendRecovery!: (value: unknown) => void;
    let messageReads = 0;
    const api = {
      baseUrl: "https://app.matrix-os.com",
      get: vi.fn(async (path: string) => {
        if (path.includes("/messages?")) {
          messageReads += 1;
          if (messageReads === 2) {
            return new Promise((resolve) => { resolveSendRecovery = resolve; });
          }
          return { messages: [message(messageReads === 1 ? "Initial message" : "Newest message")] };
        }
        if (path.endsWith("/chat")) {
          return { id: chatId, scopeId, title: "Send recovery race", lifecycle: "active", revision: "1", messageCount: "1" };
        }
        return scope;
      }),
      post: vi.fn(async () => ({ ok: true })),
      delete: vi.fn(),
      subscribe: vi.fn((_scopeId: string, onEvent: () => Promise<void>) => {
        refresh = onEvent;
        return () => undefined;
      }),
    };
    render(<ChatCollaboration view={{ kind: "chat", scopeId }} api={api} actorId="user_editor" />);
    expect(await screen.findByText("Initial message")).toBeVisible();
    let olderRefresh!: Promise<void>;
    act(() => { olderRefresh = refresh(); });
    const olderSettled = olderRefresh.then(() => null, (error: unknown) => error);
    await waitFor(() => expect(resolveSendRecovery).toBeTypeOf("function"));

    await act(async () => { await refresh(); });
    expect(screen.getByText("Newest message")).toBeVisible();
    await act(async () => {
      resolveSendRecovery({ messages: [message("Stale message")] });
      await Promise.resolve();
      expect(await olderSettled).toBeInstanceOf(Error);
    });

    expect(screen.getByText("Newest message")).toBeVisible();
    expect(screen.queryByText("Shared Chat unavailable")).toBeNull();
  });

  it("keeps a healthy Chat visible when a post-send recovery is superseded", async () => {
    const scope = {
      id: scopeId, ownerId: "user_owner", kind: "chat", resourceId: chatId,
      membershipMode: "direct", lifecycle: "shared", revision: "1", authEpoch: "1",
      authorityGeneration: "1", role: "editor",
      capabilities: { read: true, discuss: true, manageMembers: false, requestAi: false },
    };
    const message = { id: "msg_1", chatId, sequence: "1", role: "user", state: "committed", purpose: "ai_request",
      actor: { actorId: "user_owner", displayName: "Nima" }, parts: [{ type: "text", text: "Still healthy" }],
      createdAt: "2026-09-07T12:00:00.000Z" };
    let refresh!: () => Promise<void>;
    let resolveSendChat!: (value: unknown) => void;
    let resolveLiveMessages!: (value: unknown) => void;
    let chatReads = 0;
    let messageReads = 0;
    const chat = { id: chatId, scopeId, title: "Overlap Chat", lifecycle: "active", revision: "1", messageCount: "1" };
    const api = {
      baseUrl: "https://app.matrix-os.com",
      get: vi.fn(async (path: string) => {
        if (path.includes("/messages?")) {
          messageReads += 1;
          if (messageReads === 2) return new Promise((resolve) => { resolveLiveMessages = resolve; });
          return { messages: [message] };
        }
        if (path.endsWith("/chat")) {
          chatReads += 1;
          if (chatReads === 2) return new Promise((resolve) => { resolveSendChat = resolve; });
          return chat;
        }
        return scope;
      }),
      post: vi.fn(async () => ({})), delete: vi.fn(),
      subscribe: vi.fn((_scopeId: string, onEvent: () => Promise<void>) => {
        refresh = onEvent;
        return () => undefined;
      }),
    };
    const onMetadata = vi.fn();
    render(<ChatCollaboration view={{ kind: "chat", scopeId }} api={api} actorId="user_editor" onChatMetadata={onMetadata} />);
    await waitFor(() => expect(onMetadata).toHaveBeenCalledWith({ title: "Overlap Chat", role: "editor" }));
    let olderRefresh!: Promise<void>;
    act(() => { olderRefresh = refresh(); });
    const olderSettled = olderRefresh.then(() => null, (error: unknown) => error);
    await waitFor(() => expect(resolveSendChat).toBeTypeOf("function"));
    let liveRefresh!: Promise<void>;
    act(() => { liveRefresh = refresh(); });
    await waitFor(() => expect(resolveLiveMessages).toBeTypeOf("function"));
    await act(async () => {
      resolveLiveMessages({ messages: [message] });
      await liveRefresh;
    });
    await act(async () => {
      resolveSendChat(chat);
      await Promise.resolve();
      await Promise.resolve();
      expect(await olderSettled).toBeInstanceOf(Error);
    });
    expect(onMetadata).toHaveBeenLastCalledWith({ title: "Overlap Chat", role: "editor" });
    expect(screen.queryByText("Shared Chat unavailable")).toBeNull();
  });

  it("keeps viewer discussion controls read-only", async () => {
    const api = {
      baseUrl: "https://app.matrix-os.com",
      get: vi.fn(async (path: string) => {
        if (path.includes("/discussion/messages")) return { messages: [], latestSequence: "0" };
        if (path.includes("messages")) return { messages: [] };
        if (path.endsWith("/chat")) return { id: chatId, scopeId, title: "Read only", lifecycle: "active", revision: "1", messageCount: "0" };
        if (path.endsWith("/user-state")) return { readThroughSeq: "0", pinned: false, muted: false };
        return { id: scopeId, ownerId: "user_owner", kind: "chat", resourceId: chatId, membershipMode: "direct", lifecycle: "shared",
          revision: "1", authEpoch: "1", authorityGeneration: "1", role: "viewer",
          capabilities: { read: true, discuss: false, manageMembers: false, requestAi: false } };
      }),
      post: vi.fn(), delete: vi.fn(),
    };
    render(<ChatCollaboration view={{ kind: "chat", scopeId }} api={api} actorId="user_viewer" runtimeId="runtime_owner" />);
    expect(await screen.findByText("You are a viewer. You can read this chat and the team discussion.")).toBeVisible();
    expect(screen.queryByLabelText("Message Chat")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open discussion" }));
    expect(await screen.findByText("You are a viewer. You can read this discussion.")).toBeVisible();
    expect(screen.queryByLabelText("Add a discussion note")).toBeNull();
    expect(api.post).not.toHaveBeenCalled();
  });

  it("toggles the discussion layer from the Chat header", async () => {
    const api = {
      baseUrl: "https://app.matrix-os.com",
      get: vi.fn(async (path: string) => {
        if (path.includes("/discussion/messages")) return { messages: [], latestSequence: "0" };
        if (path.includes("messages")) return { messages: [] };
        if (path.endsWith("/chat")) return { id: chatId, scopeId, title: "Toggle Chat", lifecycle: "active", revision: "1", messageCount: "0" };
        if (path.split("?")[0]!.endsWith("/chat/requests")) throw new Error("SharedAiUnavailable");
        return { id: scopeId, ownerId: "user_owner", kind: "chat", resourceId: chatId, membershipMode: "direct", lifecycle: "shared",
          revision: "1", authEpoch: "1", authorityGeneration: "1", role: "viewer",
          capabilities: { read: true, discuss: false, manageMembers: false, requestAi: false } };
      }),
      post: vi.fn(), delete: vi.fn(),
    };
    render(<ChatCollaboration view={{ kind: "chat", scopeId }} api={api} actorId="user_viewer" runtimeId="runtime_owner" />);
    const trigger = await screen.findByRole("button", { name: "Open discussion" });

    fireEvent.click(trigger);
    expect(await screen.findByRole("dialog", { name: "Discussion" })).toBeVisible();
    fireEvent.click(trigger);
    expect(screen.queryByRole("dialog", { name: "Discussion" })).toBeNull();
  });

  it("shows scoped realtime reconnect state without taking discussion offline", async () => {
    let connectionChange!: (state: "connected" | "reconnecting") => void;
    const api = {
      baseUrl: "https://app.matrix-os.com",
      get: vi.fn(async (path: string) => {
        if (path.includes("messages")) return { messages: [] };
        if (path.endsWith("/chat")) return {
          id: chatId, scopeId, title: "Reconnect Chat", lifecycle: "active", revision: "1", messageCount: "0",
        };
        if (path.split("?")[0]!.endsWith("/chat/requests")) throw new Error("SharedAiUnavailable");
        return { id: scopeId, ownerId: "user_owner", kind: "chat", resourceId: chatId, membershipMode: "direct", lifecycle: "shared",
          revision: "1", authEpoch: "1", authorityGeneration: "1", role: "editor",
          capabilities: { read: true, discuss: true, manageMembers: false, requestAi: false } };
      }),
      post: vi.fn(), delete: vi.fn(),
      subscribe: vi.fn((_scopeId: string, _onEvent: () => Promise<void>, _onUnavailable: () => void,
        onConnectionChange?: (state: "connected" | "reconnecting") => void) => {
        connectionChange = onConnectionChange!;
        return () => undefined;
      }),
    };
    const onMetadata = vi.fn();
    render(<ChatCollaboration view={{ kind: "chat", scopeId }} api={api} actorId="user_editor" runtimeId="runtime_owner"
      onChatMetadata={onMetadata} />);
    await waitFor(() => expect(onMetadata).toHaveBeenCalledWith({ title: "Reconnect Chat", role: "editor" }));
    expect(screen.getByText("Connecting…")).toHaveAttribute("role", "status");

    act(() => connectionChange("reconnecting"));

    expect(screen.getByText("Reconnecting…")).toHaveAttribute("role", "status");
    expect(screen.getByLabelText("Message Chat")).toBeEnabled();

    act(() => connectionChange("connected"));
    expect(screen.queryByText("Reconnecting…")).toBeNull();
  });

  it("paginates canonical history instead of treating the first page as complete", async () => {
    const firstPage = Array.from({ length: 100 }, (_, index) => ({
      id: `msg_${index}`, chatId, sequence: String(index + 1), role: "user" as const,
      state: "committed" as const, purpose: "ai_request" as const,
      actor: { actorId: "user_owner", displayName: "Nima" }, parts: [{ type: "text" as const, text: `Message ${index + 1}` }],
      createdAt: "2026-09-07T12:00:00.000Z",
    }));
    const api = {
      baseUrl: "https://app.matrix-os.com",
      get: vi.fn(async (path: string) => {
        if (path.endsWith("after=0&limit=100")) return { messages: firstPage };
        if (path.endsWith("after=100&limit=100")) return { messages: [{
          id: "msg_101", chatId, sequence: "101", role: "user", state: "committed", purpose: "ai_request",
          actor: { actorId: "user_editor", displayName: "Ada" }, parts: [{ type: "text", text: "Latest message" }],
          createdAt: "2026-09-07T12:01:00.000Z",
        }] };
        if (path.endsWith("/chat")) return { id: chatId, scopeId, title: "Long Chat", lifecycle: "active", revision: "1", messageCount: "101" };
        return { id: scopeId, ownerId: "user_owner", kind: "chat", resourceId: chatId, membershipMode: "direct", lifecycle: "shared",
          revision: "1", authEpoch: "1", authorityGeneration: "1", role: "viewer",
          capabilities: { read: true, discuss: false, manageMembers: false, requestAi: false } };
      }),
      post: vi.fn(), delete: vi.fn(),
    };
    render(<ChatCollaboration view={{ kind: "chat", scopeId }} api={api} actorId="user_viewer" runtimeId="runtime_owner" />);
    fireEvent.click(await screen.findByRole("button", { name: "Load more messages" }));
    expect(await screen.findByText("Latest message")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Load more messages" })).toBeNull();
  });

  it("reenables history pagination when a failed recovery fences an older page", async () => {
    const firstPage = Array.from({ length: 100 }, (_, index) => ({
      id: `msg_${index}`, chatId, sequence: String(index + 1), role: "user" as const,
      state: "committed" as const, purpose: "ai_request" as const,
      actor: { actorId: "user_owner", displayName: "Nima" }, parts: [{ type: "text" as const, text: `Message ${index + 1}` }],
      createdAt: "2026-09-07T12:00:00.000Z",
    }));
    let refresh!: () => Promise<void>;
    let failRecovery = false;
    let resolvePage!: (value: unknown) => void;
    let rejectRecovery!: (reason?: unknown) => void;
    const api = {
      baseUrl: "https://app.matrix-os.com",
      get: vi.fn(async (path: string) => {
        if (path.endsWith("after=0&limit=100")) return { messages: firstPage };
        if (path.endsWith("after=100&limit=100")) return new Promise((resolve) => { resolvePage = resolve; });
        if (path.endsWith("/chat")) {
          if (failRecovery) return new Promise((_resolve, reject) => { rejectRecovery = reject; });
          return { id: chatId, scopeId, title: "Long Chat", lifecycle: "active", revision: "1", messageCount: "101" };
        }
        return { id: scopeId, ownerId: "user_owner", kind: "chat", resourceId: chatId, membershipMode: "direct", lifecycle: "shared",
          revision: "1", authEpoch: "1", authorityGeneration: "1", role: "viewer",
          capabilities: { read: true, discuss: false, manageMembers: false, requestAi: false } };
      }),
      post: vi.fn(), delete: vi.fn(),
      subscribe: vi.fn((_scopeId: string, onEvent: () => Promise<void>) => {
        refresh = onEvent;
        return () => undefined;
      }),
    };
    render(<ChatCollaboration view={{ kind: "chat", scopeId }} api={api} actorId="user_viewer" runtimeId="runtime_owner" />);
    expect(await screen.findByText("Message 1")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Load more messages" }));
    await waitFor(() => expect(resolvePage).toBeTypeOf("function"));
    failRecovery = true;
    let recovery!: Promise<void>;
    await act(async () => {
      recovery = refresh();
      await Promise.resolve();
    });
    expect(screen.getByRole("button", { name: "Loading…" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Loading…" }));
    expect(api.get.mock.calls.filter(([path]) => path.endsWith("after=100&limit=100"))).toHaveLength(1);
    await act(async () => {
      rejectRecovery(new Error("private upstream detail"));
      await expect(recovery).rejects.toThrow("private upstream detail");
      resolvePage({ messages: [] });
    });
    expect(screen.getByText("Message 1")).toBeVisible();
    expect(screen.getByRole("button", { name: "Load more messages" })).toBeEnabled();
  });

  it("recovers every canonical page without collapsing already loaded history", async () => {
    const message = (sequence: number) => ({
      id: `msg_${sequence}`, chatId, sequence: String(sequence), role: "user" as const,
      state: "committed" as const, purpose: "ai_request" as const,
      actor: { actorId: "user_owner", displayName: "Nima" },
      parts: [{ type: "text" as const, text: `Message ${sequence}` }],
      createdAt: "2026-09-07T12:00:00.000Z",
    });
    const firstPage = Array.from({ length: 100 }, (_, index) => message(index + 1));
    const secondPage = Array.from({ length: 100 }, (_, index) => message(index + 101));
    let refresh = async () => undefined;
    let messageCount = "200";
    const api = {
      baseUrl: "https://app.matrix-os.com",
      get: vi.fn(async (path: string) => {
        if (path.endsWith("after=0&limit=100")) return { messages: firstPage };
        if (path.endsWith("after=100&limit=100")) return { messages: secondPage };
        if (path.endsWith("after=200&limit=100")) return { messages: [message(201), message(202)] };
        if (path.endsWith("/chat")) return { id: chatId, scopeId, title: "Long Chat", lifecycle: "active", revision: "1", messageCount };
        return { id: scopeId, ownerId: "user_owner", kind: "chat", resourceId: chatId, membershipMode: "direct", lifecycle: "shared",
          revision: "1", authEpoch: "1", authorityGeneration: "1", role: "viewer",
          capabilities: { read: true, discuss: false, manageMembers: false, requestAi: false } };
      }),
      post: vi.fn(), delete: vi.fn(),
      subscribe: vi.fn((_scopeId: string, onEvent: () => Promise<void>) => {
        refresh = onEvent;
        return () => undefined;
      }),
    };
    render(<ChatCollaboration view={{ kind: "chat", scopeId }} api={api} actorId="user_viewer" runtimeId="runtime_owner" />);
    fireEvent.click(await screen.findByRole("button", { name: "Load more messages" }));
    expect(await screen.findByText("Message 200")).toBeVisible();
    messageCount = "202";
    await act(async () => refresh());
    expect(await screen.findByText("Message 202")).toBeVisible();
    expect(screen.getByText("Message 1")).toBeVisible();
    expect(screen.getByText("Message 200")).toBeVisible();
    expect(api.get).toHaveBeenCalledWith(expect.stringContaining("after=200&limit=100"));
  });
});
