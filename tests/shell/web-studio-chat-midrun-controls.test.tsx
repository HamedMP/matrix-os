// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanonicalChatQueuedTurn } from "@matrix-os/contracts";
import { createCanonicalChatFixture, createCanonicalProviderCatalogFixture } from "../contracts/fixtures/canonical-chat";
import { stubLegacyChatFetch } from "./legacy-navigation-fetch-fixture";

// Figma 5.12 `3067:21821` (Mid-run controls) on Web Studio Chat: a follow-up typed while a run is active waits in
// "Queued after this turn" instead of being refused, and runs once the turn ends, like Electron Desktop.

vi.mock("@/hooks/useSocket", () => ({ useSocket: () => ({ connected: true }) }));
vi.mock("@clerk/nextjs", () => ({ useOrganization: () => ({ organization: null }), useAuth: () => ({ userId: null, sessionId: null }) }));
vi.mock("../../shell/src/components/chat-provider-onboarding", () => ({ ChatProviderOnboarding: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("../../shell/src/components/chat/use-web-studio-v2-chat", () => ({ useWebStudioV2Chat: () => true }));
vi.mock("../../shell/src/components/chat/web-projects", async (original) => ({
  ...await original<typeof import("../../shell/src/components/chat/web-projects")>(),
  useWebProjects: () => ({ identity: "owner", projects: [], loading: false, error: false, retry: () => {} }),
}));

const { WebChatTabSurface } = await import("../../shell/src/components/chat/WebChatTabSurface");
const { useCanonicalChatState } = await import("../../shell/src/hooks/useCanonicalChatState");

function Harness() {
  const chat = useCanonicalChatState();
  return <WebChatTabSurface chat={chat} active visible computerLabel="Main computer" />;
}

type Steering = "same_run" | undefined;

/** A gateway double holding one running Chat, its queue, and whether the active turn has ended. */
function runningChatServer({ steering }: { steering?: Steering } = {}) {
  const { snapshot } = createCanonicalChatFixture("running");
  const { activeRun, providerBinding, project, ...chat } = snapshot.chat;
  const runs = snapshot.runs.map(run => ({ ...run, capabilitySnapshot: { ...run.capabilitySnapshot, ...(steering ? { steering } : {}) } }));
  const state = { ended: false, queued: [] as CanonicalChatQueuedTurn[], claimed: [] as CanonicalChatQueuedTurn[], steered: [] as string[] };
  const record = () => ({ chat: { ...chat, revision: chat.revision + state.queued.length + state.claimed.length },
    providerBinding, projectId: project?.projectId, ...(state.ended ? {} : { activeRun }) });
  const detail = () => ({
    record: record(), turns: snapshot.turns, runs, activities: [], queuedTurns: state.queued,
    messages: [...snapshot.messages, ...state.claimed.map((turn, index) => ({
      id: `msg_claimed_${index}`, chatId: chat.id, seq: 10 + index, role: "user", state: "committed", parts: turn.parts, createdAt: chat.createdAt,
    }))],
  });
  const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url, "https://matrix.test").pathname;
    if (url.includes("/api/chat-providers")) return Response.json(createCanonicalProviderCatalogFixture());
    if (url.includes("/api/chats/events?")) return new Response(new ReadableStream(), { headers: { "content-type": "text/event-stream" } });
    if (path === `/api/chats/${chat.id}/queued-turns` && init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      const queued: CanonicalChatQueuedTurn = {
        id: `qturn_${state.queued.length + 1}`, chatId: chat.id, clientRequestId: body.clientRequestId, position: state.queued.length + 1,
        parts: body.parts, selection: body.selection, interactionMode: body.interactionMode, permissionMode: body.permissionMode,
        createdAt: chat.createdAt, updatedAt: chat.updatedAt,
      };
      state.queued = [...state.queued, queued];
      return Response.json({ queuedTurn: queued, queueDepth: state.queued.length }, { status: 201 });
    }
    if (/\/queued-turns\/[^/]+\/steer$/.test(path) && init?.method === "POST") {
      const id = path.split("/").at(-2)!;
      state.steered.push(id);
      const turn = state.queued.find(item => item.id === id)!;
      state.queued = state.queued.filter(item => item.id !== id);
      state.claimed = [...state.claimed, turn];
      return Response.json({ steering: "accepted", queuedTurnId: id, message: detail().messages.at(-1) });
    }
    if (url.includes("/api/chats?")) return Response.json({ items: [record()] });
    if (path === `/api/chats/${chat.id}`) return Response.json(detail());
    throw new Error(`Unexpected request in mid-run fixture: ${init?.method ?? "GET"} ${path}`);
  });
  stubLegacyChatFetch(fetchFn);
  const posts = (pattern: RegExp) => fetchFn.mock.calls.filter(([url, init]) => init?.method === "POST" && pattern.test(new URL(url, "https://matrix.test").pathname));
  return {
    state,
    queuePosts: () => posts(/\/queued-turns$/),
    directTurnPosts: () => posts(/\/turns$/).filter(([url]) => !/queued-turns$/.test(new URL(url, "https://matrix.test").pathname)),
    steerPosts: () => posts(/\/steer$/),
    /** The active turn ends and the gateway claims the queue head as the next turn. */
    endTurn() {
      state.ended = true;
      state.claimed = [...state.claimed, ...state.queued];
      state.queued = [];
    },
  };
}

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function composerWhileRunning() {
  render(<Harness />);
  // The queue placeholder needs the running Chat and a ready route. The composer remounts once the Chat loads, so
  // look the editor up again rather than holding the first one.
  const editor = () => screen.getByRole("textbox", { name: "Message chat" });
  await waitFor(() => expect(editor()).toHaveAttribute("placeholder", "Queue a follow-up…"), { timeout: 5_000 });
  return editor() as HTMLTextAreaElement;
}

describe("Web Studio Chat mid-run queue (Figma 5.12, step 1)", () => {
  // Fault: Web refused a plain-text follow-up while a run was active (only @-referenced drafts could queue).
  it("queues a plain-text follow-up on Enter, clears the composer, and runs it after the active turn ends", async () => {
    const server = runningChatServer();
    const editor = await composerWhileRunning();

    fireEvent.change(editor, { target: { value: "Also update the docs page for reconnect" } });
    fireEvent.keyDown(editor, { key: "Enter" });

    const queue = await screen.findByRole("region", { name: "Queued turns" });
    expect(within(queue).getByText("Queued after this turn")).toBeInTheDocument();
    await waitFor(() => expect(within(queue).getAllByRole("listitem")).toHaveLength(1));
    expect(within(queue).getByText("Also update the docs page for reconnect")).toBeInTheDocument();
    expect(server.queuePosts()).toHaveLength(1);
    expect(server.directTurnPosts()).toHaveLength(0);
    expect(editor).toHaveValue("");

    server.endTurn();
    // The hook re-reads the Chat while its event stream is still attaching; the claimed turn joins the transcript.
    await waitFor(() => expect(screen.queryByRole("region", { name: "Queued turns" })).toBeNull(), { timeout: 5_000 });
    expect(screen.getByText("Also update the docs page for reconnect")).toBeInTheDocument();
    expect(server.directTurnPosts()).toHaveLength(0);
  });

  // Fault: an empty draft or a disconnected composer must still never queue.
  it("keeps Stop for an empty draft and never queues whitespace", async () => {
    const server = runningChatServer();
    const editor = await composerWhileRunning();
    expect(screen.getByRole("button", { name: "Stop", exact: true })).toBeInTheDocument();
    fireEvent.change(editor, { target: { value: "   " } });
    fireEvent.keyDown(editor, { key: "Enter" });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(server.queuePosts()).toHaveLength(0);
    expect(server.directTurnPosts()).toHaveLength(0);
  });
});
