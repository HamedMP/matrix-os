// @vitest-environment jsdom
// ENG-767 §19 (Figma 100.10) on Web Mobile: phones decide invitations and open shares read only. Faults caught: a
// decision sent twice on a double tap, a grant Decline with no route behind it, the resource name before Accept, a
// Desktop Editor's share opened with write access, and any collaboration write other than an invitation decision.

import React from "react";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const INVITE = "11111111-1111-4111-8111-111111111111";
const SCOPE = "22222222-2222-4222-8222-222222222222";
const GRANT_SCOPE = "33333333-3333-4333-8333-333333333333";
const GRANT = "44444444-4444-4444-8444-444444444444";
const CHAT_SCOPE = "55555555-5555-4555-8555-555555555555";

const invited = {
  status: "invited", scopeId: SCOPE, runtimeId: "rt_mac", ownerId: "user_nima", kind: "project", authorityGeneration: 1, invitationId: INVITE,
  resource: { id: INVITE, scopeId: SCOPE, owner: { actorId: "user_nima", displayName: "Nima" }, target: { actorId: "me", displayName: "Me" }, scopeKind: "project", role: "editor", status: "pending", expiresAt: "2026-12-17T00:00:00.000Z", revision: "7" },
};
const grant = { status: "organization_pending", scopeId: GRANT_SCOPE, runtimeId: "rt_vm", ownerId: "user_hamed", kind: "terminal", authorityGeneration: 1, organizationId: "org_acme", grantId: GRANT };
const accepted = {
  status: "accepted", scopeId: CHAT_SCOPE, runtimeId: "rt_mac", ownerId: "user_nima", kind: "chat", authorityGeneration: 1,
  resource: {
    scope: { id: CHAT_SCOPE, ownerId: "user_nima", kind: "chat", resourceId: "chat_1", membershipMode: "direct", lifecycle: "shared", revision: "1", authEpoch: "1", authorityGeneration: "1", role: "editor", capabilities: { read: true, discuss: true, manageMembers: false, requestAi: true, observeTerminal: false } },
    chat: { id: "chat_1", scopeId: CHAT_SCOPE, title: "Flaky reconnect test", lifecycle: "active", revision: "1", messageCount: "3" },
  },
};

const { api } = vi.hoisted(() => ({
  api: {
    baseUrl: "https://app.matrix-os.com",
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));
vi.mock("../../shell/src/lib/collaboration.js", () => ({ createShellCollaborationApi: () => api, releaseShellCollaborationApi: vi.fn() }));
vi.mock("@matrix-os/ui", async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), notifyCollaborationDiscoveryChanged: vi.fn() }));

import { useMobileShellStore } from "../../shell/src/stores/mobile-shell-store.js";
import { WebInboxInvitations, WebSharedWithMeScreen } from "../../shell/src/components/mobile/studio/web-team-sharing-mounts.js";

function renderWithQuery(node: React.ReactNode) {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);
}

/** Every collaboration call a phone made: only directory reads and the invitation or grant decisions are allowed. */
function expectOnlyReadsAndDecisions() {
  for (const [path] of api.get.mock.calls) expect(String(path)).toMatch(/^\/api\/collaboration\/(inbox|shared)$/);
  for (const [path] of api.post.mock.calls) expect(String(path)).toMatch(/^\/api\/collaboration\/(invitations\/[0-9a-f-]{36}\/(accept|decline)|scopes\/[0-9a-f-]{36}\/grants\/[0-9a-f-]{36}\/accept)$/);
  expect(api.put).not.toHaveBeenCalled();
  expect(api.patch).not.toHaveBeenCalled();
  expect(api.delete).not.toHaveBeenCalled();
}

describe("Web Mobile team sharing (ENG-767 §19, Figma 100.10)", () => {
  beforeEach(() => {
    api.get.mockImplementation(async (path: string) => ({ items: path.endsWith("/inbox") ? [invited, grant] : [accepted] }));
    api.post.mockImplementation(async () => ({ scopeId: SCOPE }));
    useMobileShellStore.setState({ tab: "inbox", selection: "all", filter: "all", openSession: null, openItem: null, classic: false, classicLaunch: null, sharedWithMe: null });
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("previews an invitation with who, kind, role and the phone note, never the resource name", async () => {
    renderWithQuery(<WebInboxInvitations />);
    const card = await screen.findByTestId(`web-invitation-${INVITE}`);
    expect(within(card).getByRole("heading", { name: "Nima invited you to a project" })).toBeInTheDocument();
    expect(card).toHaveTextContent("Editor");
    expect(card).toHaveTextContent("On your phone you can look. Edit and type on a computer.");
    expect(screen.queryByText(/Flaky/)).toBeNull();
    expectOnlyReadsAndDecisions();
  });

  it("Accept sends one bound decision on a double tap, then opens Shared with me with the item noted", async () => {
    renderWithQuery(<WebInboxInvitations />);
    const card = await screen.findByTestId(`web-invitation-${INVITE}`);
    const accept = within(card).getByRole("button", { name: "Accept" });
    fireEvent.click(accept);
    fireEvent.click(accept);
    await waitFor(() => expect(useMobileShellStore.getState().sharedWithMe).toEqual({ added: SCOPE }));
    expect(useMobileShellStore.getState().tab).toBe("more");
    expect(api.post).toHaveBeenCalledTimes(1);
    const [path, body] = api.post.mock.calls[0]!;
    expect(path).toBe(`/api/collaboration/invitations/${INVITE}/accept`);
    expect(body).toMatchObject({ expectedRevision: "7" });
    expectOnlyReadsAndDecisions();
  });

  it("Decline sends the decline decision and opens nothing", async () => {
    renderWithQuery(<WebInboxInvitations />);
    fireEvent.click(within(await screen.findByTestId(`web-invitation-${INVITE}`)).getByRole("button", { name: "Decline" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(`/api/collaboration/invitations/${INVITE}/decline`, expect.objectContaining({ expectedRevision: "7" })));
    expect(useMobileShellStore.getState().sharedWithMe).toBeNull();
  });

  it("a failed decision shows reviewed copy, never the raw transport or Zod message (t22n P2)", async () => {
    api.post.mockRejectedValueOnce(new Error("fetch failed: ECONNREFUSED 10.0.0.4:4000"));
    renderWithQuery(<WebInboxInvitations />);
    fireEvent.click(within(await screen.findByTestId(`web-invitation-${INVITE}`)).getByRole("button", { name: "Accept" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't do that. Try again.");
    expect(screen.queryByText(/ECONNREFUSED/)).toBeNull();
  });

  it("a first-open team grant offers Accept only, through the grant route", async () => {
    renderWithQuery(<WebInboxInvitations />);
    fireEvent.click(await screen.findByRole("button", { name: /Hamed shared a terminal with your team|Someone shared a terminal with your team/ }));
    const card = await screen.findByTestId(`web-invitation-${GRANT}`);
    expect(within(card).queryByRole("button", { name: "Decline" })).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(`/api/collaboration/scopes/${GRANT_SCOPE}/grants/${GRANT}/accept`, {}));
  });

  it("Shared with me groups by owner and computer, reads a Desktop Editor as read only here, and opens without fetching content", async () => {
    renderWithQuery(<WebSharedWithMeScreen added={CHAT_SCOPE} onBack={vi.fn()} />);
    expect(await screen.findByText("Flaky reconnect test added. You can look at it here.")).toBeInTheDocument();
    const group = screen.getByRole("region", { name: "Nima · Their computer" });
    expect(group).toHaveTextContent("Online");
    expect(group).toHaveTextContent("Editor · read only here");
    fireEvent.click(within(group).getByRole("button", { name: /Flaky reconnect test/ }));
    expect(screen.getByRole("heading", { name: "Flaky reconnect test" })).toBeInTheDocument();
    expect(screen.getByText("Looking at this on the phone isn't available yet. Open it on a computer.")).toBeInTheDocument();
    expect(screen.getByText("Read only on the phone. Reply from a computer.")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
    expectOnlyReadsAndDecisions();
    expect(api.post).not.toHaveBeenCalled();
  });
});
