// @vitest-environment jsdom

import React, { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatCollaborationView } from "@matrix-os/ui";
import { ChatApp } from "../../shell/src/components/ChatApp";

// Web Desktop and Web Canvas render shared Chat through ChatApp. Fault detected: a
// Viewer gets a write affordance, Message team starts an AI run, Ask the agent is
// offered when the owner cannot run it, or a revoked scope keeps its view open.
const scopeId = "10000000-0000-4000-8000-000000000001";
const mock = vi.hoisted(() => ({
  role: "editor" as "owner" | "editor" | "viewer",
  requestAi: true,
  aiStatus: "available" as string,
  aiStatusReady: Promise.resolve(),
  posts: [] as Array<{ path: string; body: unknown }>,
  onUnavailable: null as null | (() => void),
  unsubscribe: vi.fn(),
  /** Messages the owner committed after a Message team post. */
  committed: [] as unknown[],
}));

function scope() {
  const writable = mock.role !== "viewer";
  return {
    id: scopeId, ownerId: "user_owner", kind: "chat", resourceId: "chat_shared", membershipMode: "direct",
    lifecycle: "shared", revision: "1", authEpoch: "1", authorityGeneration: "1", role: mock.role,
    capabilities: { read: true, discuss: writable, manageMembers: mock.role === "owner", requestAi: writable && mock.requestAi },
  };
}
const chat = { id: "chat_shared", scopeId, title: "Flaky reconnect test", lifecycle: "active", revision: "1", messageCount: "1" };
const history = [{
  id: "msg_one", chatId: "chat_shared", sequence: "1", role: "user", state: "committed", purpose: "discussion",
  actor: { actorId: "user_owner", displayName: "Nima" }, parts: [{ type: "text", text: "The test fails 1 in 5 runs" }],
  createdAt: "2026-12-10T10:02:00.000Z",
}];

vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ isLoaded: true, userId: "user_editor" }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("../../shell/src/hooks/useBrowserOrigin", () => ({ useBrowserOrigin: () => "https://app.matrix-os.com" }));
vi.mock("../../shell/src/lib/collaboration", () => {
  const api = {
    baseUrl: "https://app.matrix-os.com",
    get: vi.fn(async (path: string) => {
      if (path.includes("/discussion/messages")) return { messages: [], latestSequence: "0" };
      if (path.includes("/discussion/user-state")) return { readThroughSeq: "0" };
      if (path.split("?")[0]!.endsWith("/chat/requests")) {
        await mock.aiStatusReady;
        return { requests: [], approvals: [], capability: { status: mock.aiStatus }, resourceRevision: "1" };
      }
      if (path.includes("/chat/messages")) return { messages: [...history, ...mock.committed] };
      if (path.endsWith("/chat")) return { ...chat, messageCount: String(history.length + mock.committed.length) };
      if (path.endsWith(`/scopes/${scopeId}`)) return scope();
      if (path.includes("/inbox") || path.includes("/shared")) return { items: [] };
      throw new Error(`Unexpected GET ${path}`);
    }),
    post: vi.fn(async (path: string, body: unknown) => {
      mock.posts.push({ path, body });
      if (path.endsWith("/chat/requests")) return { request: {
        id: "qturn_one", chatId: "chat_shared", acceptedSequence: "1", actor: { actorId: "user_editor", displayName: "Ada" },
        state: "queued", text: "Run it 20 times", acceptedAt: "2026-12-10T10:07:00.000Z", updatedAt: "2026-12-10T10:07:00.000Z",
      }, resourceRevision: "2" };
      mock.committed.push({
        id: "msg_two", chatId: "chat_shared", sequence: "2", role: "user", state: "committed", purpose: "discussion",
        actor: { actorId: "user_editor", displayName: "Ada" }, parts: [{ type: "text", text: (body as { text: string }).text }],
        createdAt: "2026-12-10T10:05:00.000Z",
      });
      return { id: "msg_two" };
    }),
    patch: vi.fn(async () => ({ readThroughSeq: "1", pinned: false, muted: false })),
    delete: vi.fn(),
    subscribe: vi.fn((_scope: string, _onEvent: () => void, onUnavailable: () => void) => {
      mock.onUnavailable = onUnavailable;
      return mock.unsubscribe;
    }),
  };
  return { createShellCollaborationApi: () => api, releaseShellCollaborationApi: vi.fn() };
});

function Host({ onOpenSharedHome }: { onOpenSharedHome?: () => void }) {
  const [view, setView] = useState<ChatCollaborationView>({ kind: "chat", scopeId });
  return <ChatApp collaborationView={view} messages={[]} sessionId={undefined} busy={false} connected
    conversations={[]} onNewChat={vi.fn()} onSwitchConversation={vi.fn()} onSubmit={vi.fn()}
    onOpenSharedHome={() => { onOpenSharedHome?.(); setView({ kind: "home" }); }} />;
}

const aiRequests = () => mock.posts.filter(({ path }) => path.endsWith("/chat/requests"));

describe("Web shared Chat role gating", () => {
  beforeEach(() => {
    mock.role = "editor";
    mock.requestAi = true;
    mock.aiStatus = "available";
    mock.aiStatusReady = Promise.resolve();
    mock.posts = [];
    mock.onUnavailable = null;
    mock.unsubscribe.mockClear();
    mock.committed = [];
    window.localStorage.clear();
  });
  afterEach(cleanup);

  it("gives a Viewer the history and discussion with no composer at all", async () => {
    mock.role = "viewer";
    render(<Host />);
    expect(await screen.findByText("The test fails 1 in 5 runs")).toBeVisible();
    expect(screen.getByText("You are a viewer. You can read this chat and the team discussion.")).toBeVisible();
    expect(screen.queryByLabelText("Message Chat")).toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Message team" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open discussion" }));
    expect(await screen.findByRole("dialog", { name: "Discussion" })).toBeVisible();
    expect(screen.queryByLabelText("Add a discussion note")).toBeNull();
    expect(screen.queryByRole("button", { name: "Post note" })).toBeNull();
    expect(mock.posts).toEqual([]);
  });

  it("posts Message team to the Chat discussion route and starts zero AI runs", async () => {
    const capability = Promise.withResolvers<void>();
    mock.aiStatusReady = capability.promise;
    render(<Host />);
    const askAgent = await screen.findByRole("button", { name: "Ask the agent" });
    expect(askAgent).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Message Chat"), { target: { value: "Same on my iMac" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(mock.posts).toContainEqual({
      path: `/api/collaboration/scopes/${scopeId}/chat/messages`,
      body: expect.objectContaining({ text: "Same on my iMac", expectedRevision: "1" }),
    }));
    expect(aiRequests()).toEqual([]);
    // The note joins the conversation, attributed and marked as human discussion.
    const note = (await screen.findByText("Same on my iMac")).closest("article")!;
    expect(note).toHaveTextContent("Ada");
    expect(note).toHaveTextContent("(You)");
    expect(note).toHaveTextContent("To the team");
    expect(screen.getByLabelText("Message Chat")).toHaveValue("");
    capability.resolve();
    await waitFor(() => expect(askAgent).toBeEnabled());
  });

  it("posts Ask the agent only to the shared AI request route when the agent is available", async () => {
    const capability = Promise.withResolvers<void>();
    mock.aiStatusReady = capability.promise;
    render(<Host />);
    const askAgent = await screen.findByRole("button", { name: "Ask the agent" });
    expect(askAgent).toBeDisabled();
    capability.resolve();
    await waitFor(() => expect(askAgent).toBeEnabled());
    fireEvent.click(askAgent);
    expect(askAgent).toHaveAttribute("aria-pressed", "true");
    fireEvent.change(screen.getByLabelText("Message Chat"), { target: { value: "Run it 20 times" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(mock.posts).toEqual([{
      path: `/api/collaboration/scopes/${scopeId}/chat/requests`,
      body: expect.objectContaining({ text: "Run it 20 times" }),
    }]));
  });

  it("disables Ask the agent with the reason and keeps Message team when the agent is unavailable", async () => {
    mock.aiStatus = "unavailable";
    render(<Host />);
    expect(await screen.findByText("Asking the agent is unavailable right now. Messages to the team still work.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Ask the agent" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Message Chat"), { target: { value: "Heads up" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(mock.posts.map(({ path }) => path)).toEqual([`/api/collaboration/scopes/${scopeId}/chat/messages`]));
  });

  it("clears the shared view and stops the stream when the scope becomes unavailable", async () => {
    const onOpenSharedHome = vi.fn();
    render(<Host onOpenSharedHome={onOpenSharedHome} />);
    expect(await screen.findByText("The test fails 1 in 5 runs")).toBeVisible();
    await waitFor(() => expect(mock.onUnavailable).toBeTypeOf("function"));

    act(() => mock.onUnavailable!());

    expect(onOpenSharedHome).toHaveBeenCalledOnce();
    await waitFor(() => expect(document.querySelector('[data-slot="native-shared-chat"]')).toBeNull());
    expect(screen.queryByText("The test fails 1 in 5 runs")).toBeNull();
    expect(mock.unsubscribe).toHaveBeenCalled();
  });
});
