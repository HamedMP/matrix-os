// @vitest-environment jsdom

import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CanonicalChatWorkspace } from "../../desktop/src/renderer/src/features/chat/CanonicalChatWorkspace";
import { useConnection } from "../../desktop/src/renderer/src/stores/connection";
import { createCanonicalChatWorkspaceClient, providerCatalog } from "./canonical-chat-workspace-test-utils";

// Electron Desktop renders a shared Chat inside the canonical Chat workspace through
// the same shared panel as Web. Fault detected: a Viewer gets a write affordance,
// Message team starts an AI run, Ask the agent is offered when the owner cannot run
// it, or a revoked scope keeps its view and stream alive.
const scopeId = "10000000-0000-4000-8000-000000000001";
const mock = vi.hoisted(() => ({
  role: "editor" as "owner" | "editor" | "viewer",
  aiStatus: "available" as string,
  aiStatusReady: Promise.resolve(),
  posts: [] as Array<{ path: string; body: unknown }>,
  onUnavailable: null as null | (() => void),
  unsubscribe: vi.fn(),
}));

function scope() {
  const writable = mock.role !== "viewer";
  return {
    id: scopeId, ownerId: "user_owner", kind: "chat", resourceId: "chat_shared", membershipMode: "direct",
    lifecycle: "shared", revision: "1", authEpoch: "1", authorityGeneration: "1", role: mock.role,
    capabilities: { read: true, discuss: writable, manageMembers: mock.role === "owner", requestAi: writable },
  };
}
const chat = { id: "chat_shared", scopeId, title: "Flaky reconnect test", lifecycle: "active", revision: "1", messageCount: "1" };
const history = [{
  id: "msg_one", chatId: "chat_shared", sequence: "1", role: "user", state: "committed", purpose: "discussion",
  actor: { actorId: "user_owner", displayName: "Nima" }, parts: [{ type: "text", text: "The test fails 1 in 5 runs" }],
  createdAt: "2026-12-10T10:02:00.000Z",
}];

vi.mock("../../desktop/src/renderer/src/lib/collaboration", () => ({
  releaseDesktopCollaborationApi: vi.fn(),
  createDesktopCollaborationApi: () => ({
    baseUrl: "https://app.matrix-os.com",
    get: vi.fn(async (path: string) => {
      if (path.includes("/discussion/messages")) return { messages: [], latestSequence: "0" };
      if (path.includes("/discussion/user-state")) return { readThroughSeq: "0" };
      if (path.split("?")[0]!.endsWith("/chat/requests")) {
        await mock.aiStatusReady;
        return { requests: [], approvals: [], capability: { status: mock.aiStatus }, resourceRevision: "1" };
      }
      if (path.includes("/chat/messages")) return { messages: history };
      if (path.endsWith("/chat")) return chat;
      if (path.endsWith(`/scopes/${scopeId}`)) return scope();
      return { items: [] };
    }),
    post: vi.fn(async (path: string, body: unknown) => {
      mock.posts.push({ path, body });
      if (path.endsWith("/chat/requests")) return { request: {
        id: "qturn_one", chatId: "chat_shared", acceptedSequence: "1", actor: { actorId: "user_editor", displayName: "Ada" },
        state: "queued", text: "Run it 20 times", acceptedAt: "2026-12-10T10:07:00.000Z", updatedAt: "2026-12-10T10:07:00.000Z",
      }, resourceRevision: "2" };
      return { id: "msg_two" };
    }),
    patch: vi.fn(async () => ({ readThroughSeq: "1", pinned: false, muted: false })),
    delete: vi.fn(),
    subscribe: vi.fn((_scope: string, _onEvent: () => void, onUnavailable: () => void) => {
      mock.onUnavailable = onUnavailable;
      return mock.unsubscribe;
    }),
  }),
}));

function renderWorkspace(onSharedChatUnavailable?: (scopeId: string) => void) {
  return render(<CanonicalChatWorkspace client={createCanonicalChatWorkspaceClient()} projectId={null}
    sharedScopeId={scopeId} initialView="conversation" active catalog={providerCatalog}
    onSharedChatUnavailable={onSharedChatUnavailable} />);
}

const aiRequests = () => mock.posts.filter(({ path }) => path.endsWith("/chat/requests"));

describe("Electron shared Chat role gating", () => {
  beforeEach(() => {
    mock.role = "editor";
    mock.aiStatus = "available";
    mock.aiStatusReady = Promise.resolve();
    mock.posts = [];
    mock.onUnavailable = null;
    mock.unsubscribe.mockClear();
    window.localStorage.clear();
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    useConnection.setState({
      ...useConnection.getInitialState(),
      userId: "user_editor",
      platformHost: "https://app.matrix-os.com",
    }, true);
  });
  afterEach(cleanup);

  it("gives a Viewer the history and discussion with no composer at all", async () => {
    mock.role = "viewer";
    renderWorkspace();
    expect(await screen.findByText("The test fails 1 in 5 runs")).toBeVisible();
    expect(screen.getByText("You are a viewer. You can read this chat and the team discussion.")).toBeVisible();
    expect(screen.queryByLabelText("Message Chat")).toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Ask the agent" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open discussion" }));
    expect(await screen.findByRole("dialog", { name: "Discussion" })).toBeVisible();
    expect(screen.queryByLabelText("Add a discussion note")).toBeNull();
    expect(mock.posts).toEqual([]);
  });

  it("posts Message team to the Chat discussion route and starts zero AI runs", async () => {
    renderWorkspace();
    const askAgent = await screen.findByRole("button", { name: "Ask the agent" });
    await waitFor(() => expect(askAgent).toBeEnabled());
    fireEvent.change(screen.getByLabelText("Message Chat"), { target: { value: "Same on my iMac" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(mock.posts).toContainEqual({
      path: `/api/collaboration/scopes/${scopeId}/chat/messages`,
      body: expect.objectContaining({ text: "Same on my iMac" }),
    }));
    expect(aiRequests()).toEqual([]);
  });

  it("posts Ask the agent only to the shared AI request route when the agent is available", async () => {
    const capability = Promise.withResolvers<void>();
    mock.aiStatusReady = capability.promise;
    renderWorkspace();
    const askAgent = await screen.findByRole("button", { name: "Ask the agent" });
    expect(askAgent).toBeDisabled();
    capability.resolve();
    await waitFor(() => expect(askAgent).toBeEnabled());
    fireEvent.click(askAgent);
    expect(askAgent).toHaveAttribute("aria-pressed", "true");
    fireEvent.change(screen.getByLabelText("Message Chat"), { target: { value: "Run it 20 times" } });
    const send = screen.getByRole("button", { name: "Send" });
    expect(send).toBeEnabled();
    fireEvent.click(send);
    await waitFor(() => expect(mock.posts).toEqual([{
      path: `/api/collaboration/scopes/${scopeId}/chat/requests`,
      body: expect.objectContaining({ text: "Run it 20 times" }),
    }]));
  });

  it("disables Ask the agent with the collaborator reason when the owner has no shared binding", async () => {
    mock.aiStatus = "owner_binding_required";
    renderWorkspace();
    expect(await screen.findByText("Waiting for the owner’s first turn. Messages to the team still work.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Ask the agent" })).toBeDisabled();
    expect(screen.getByLabelText("Message Chat")).toBeEnabled();
  });

  it("clears the shared view, stops the stream and tells the host when the scope becomes unavailable", async () => {
    const onSharedChatUnavailable = vi.fn();
    renderWorkspace(onSharedChatUnavailable);
    expect(await screen.findByText("The test fails 1 in 5 runs")).toBeVisible();
    await waitFor(() => expect(mock.onUnavailable).toBeTypeOf("function"));

    act(() => mock.onUnavailable!());

    expect(onSharedChatUnavailable).toHaveBeenCalledWith(scopeId);
    expect(document.querySelector('[data-slot="native-shared-chat"]')).toBeNull();
    expect(screen.queryByText("The test fails 1 in 5 runs")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("Shared Chat unavailable");
    expect(mock.unsubscribe).toHaveBeenCalled();
  });
});
