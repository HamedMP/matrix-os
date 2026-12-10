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

/**
 * A gateway double holding one running Chat, its queue, and whether the active turn has ended. `approval` leaves a
 * command approval waiting on the run.
 */
function runningChatServer({ steering, approval = false }: { steering?: Steering; approval?: boolean } = {}) {
  const { snapshot } = createCanonicalChatFixture(approval ? "approval_required" : "running");
  const { activeRun: fixtureRun, providerBinding, project, ...chat } = snapshot.chat;
  const activeRun = fixtureRun!;
  const runs = snapshot.runs.map(run => ({ ...run, capabilitySnapshot: { ...run.capabilitySnapshot, ...(steering ? { steering } : {}) } }));
  const activities = approval ? [{ id: "evt_command_approval", chatId: chat.id, runId: activeRun.runId, occurredAt: chat.updatedAt,
    type: "approval.requested", approvalId: "approval_cmd", title: "Run a command · “bun run test”", risk: "high",
    allowedDecisions: ["approve", "decline", "cancel"] }] : [];
  const state = { ended: false, queued: [] as CanonicalChatQueuedTurn[], claimed: [] as CanonicalChatQueuedTurn[], steered: [] as string[] };
  const message = (turn: CanonicalChatQueuedTurn, index: number) => ({
    id: `msg_claimed_${index}`, chatId: chat.id, seq: 10 + index, role: "user", state: "committed", parts: turn.parts, createdAt: chat.createdAt,
    ...(state.steered.includes(turn.id) ? { runId: activeRun.runId, turnId: activeRun.turnId } : {}),
  });
  const record = () => ({ chat: { ...chat, revision: chat.revision + state.queued.length + 2 * state.claimed.length },
    providerBinding, projectId: project?.projectId, ...(state.ended ? {} : { activeRun }) });
  const detail = () => ({
    record: record(), turns: snapshot.turns, runs, activities, queuedTurns: state.queued,
    messages: [...snapshot.messages, ...state.claimed.map(message)],
  });
  const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url, "https://matrix.test").pathname;
    if (url.includes("/api/chat-providers")) return Response.json(createCanonicalProviderCatalogFixture());
    if (url.includes("/api/chats/events?")) return new Response(new ReadableStream(), { headers: { "content-type": "text/event-stream" } });
    if (path === `/api/chats/${chat.id}/queued-turns` && init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      const queued: CanonicalChatQueuedTurn = {
        id: `qturn_${state.queued.length + state.claimed.length + 1}`, chatId: chat.id, clientRequestId: body.clientRequestId, position: state.queued.length + 1,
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
      return Response.json({ runId: activeRun.runId, turnId: activeRun.turnId, steering: "accepted", message: detail().messages.at(-1) });
    }
    if (path.includes("/approvals/") && init?.method === "POST") {
      return Response.json({ approvalId: "approval_cmd", decision: "approve", submission: "accepted" });
    }
    if (path === `/api/chats/${chat.id}/runs/${activeRun.runId}/cancel` && init?.method === "POST") {
      state.ended = true;
      return Response.json({ run: { ...runs[0]!, status: "aborted", outcome: "aborted", completedAt: chat.updatedAt }, cancellation: "aborted" });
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
    approvalPosts: () => posts(/\/approvals\//),
    cancelPosts: () => posts(/\/cancel$/),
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

const settle = () => new Promise(resolve => setTimeout(resolve, 100));
const ctrlEnter = (editor: HTMLElement) => fireEvent.keyDown(editor, { key: "Enter", ctrlKey: true });

describe("Web Studio Chat Steer/Queue switch (Figma 5.12, step 2)", () => {
  // Fault: the switch was missing under the Studio composer, or stayed after the run ended.
  it("shows Steer now and Queue under the composer only while a run is active", async () => {
    const server = runningChatServer({ steering: "same_run" });
    await composerWhileRunning();
    const group = screen.getByRole("radiogroup", { name: "When to send a follow-up" });
    expect(within(group).getByRole("radio", { name: "Queue" })).toHaveAttribute("aria-checked", "true");
    expect(within(group).getByRole("radio", { name: "Steer now" })).toBeEnabled();
    const row = screen.getByTestId("composer-context-row");
    expect(row.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    server.endTurn();
    await waitFor(() => expect(screen.queryByRole("radiogroup", { name: "When to send a follow-up" })).toBeNull(), { timeout: 5_000 });
  });

  // Fault: Ctrl+Enter queued (or sent a new turn) instead of steering a run that takes same-run steering.
  it("steers the active run with Ctrl+Enter when it accepts same-run steering", async () => {
    const server = runningChatServer({ steering: "same_run" });
    const editor = await composerWhileRunning();
    fireEvent.change(editor, { target: { value: "Use an injectable timer instead" } });
    ctrlEnter(editor);
    await waitFor(() => expect(server.steerPosts()).toHaveLength(1));
    expect(server.queuePosts()).toHaveLength(1);
    expect(server.state.steered).toEqual(["qturn_1"]);
    expect(server.directTurnPosts()).toHaveLength(0);
    await waitFor(() => expect(screen.getByText("Use an injectable timer instead")).toBeInTheDocument());
    expect(screen.queryByRole("region", { name: "Queued turns" })).toBeNull();
    expect(editor).toHaveValue("");
  });

  // Fault: the per-row Steer now and the switch disagreed about whether the run can be steered.
  it("steers a queued row with the same capability, and Enter steers once Steer now is picked", async () => {
    const server = runningChatServer({ steering: "same_run" });
    const editor = await composerWhileRunning();
    fireEvent.change(editor, { target: { value: "Then run the e2e shell suite" } });
    fireEvent.keyDown(editor, { key: "Enter" });
    const queue = await screen.findByRole("region", { name: "Queued turns" });
    fireEvent.click(within(queue).getByRole("button", { name: "Steer Then run the e2e shell suite" }));
    await waitFor(() => expect(server.state.steered).toEqual(["qturn_1"]));

    fireEvent.click(screen.getByRole("radio", { name: "Steer now" }));
    expect(screen.getByRole("radio", { name: "Steer now" })).toHaveAttribute("aria-checked", "true");
    fireEvent.change(editor, { target: { value: "Keep the 2s timer as a fallback" } });
    fireEvent.keyDown(editor, { key: "Enter" });
    await waitFor(() => expect(server.state.steered).toEqual(["qturn_1", "qturn_2"]));
    expect(server.directTurnPosts()).toHaveLength(0);
  });

  // Fault (Figma 5.12): the round action turned into a text "Queue next"/"Send" during a run instead of Stop.
  it("keeps the round Stop action during a run, even with a draft, and Stop stops the run", async () => {
    const server = runningChatServer({ steering: "same_run" });
    const editor = await composerWhileRunning();
    fireEvent.change(editor, { target: { value: "Also update the docs" } });
    const toolbar = document.querySelector<HTMLElement>('[data-slot="prompt-input-toolbar"]')!;
    expect(within(toolbar).queryByRole("button", { name: "Queue next" })).toBeNull();
    expect(within(toolbar).queryByRole("button", { name: "Send" })).toBeNull();
    expect(screen.queryByText("Queue next")).toBeNull();
    // Figma 5.12: a solid dark round button with the square stop glyph, not the pink ring.
    const stop = within(toolbar).getByRole("button", { name: "Stop", exact: true });
    expect(stop).toHaveAttribute("data-stop-glyph", "square");
    expect(stop.style.background).toContain("--studio-action-primary");
    expect(stop.style.background).not.toMatch(/danger|destructive/);
    fireEvent.click(stop);
    await waitFor(() => expect(server.cancelPosts()).toHaveLength(1));
    expect(server.queuePosts()).toHaveLength(0);
    expect(editor).toHaveValue("Also update the docs");
  });

  // Fault: the hint row under the composer drifted from Figma 5.12's single line.
  it("shows the one Figma hint row under the composer while a run is active", async () => {
    runningChatServer({ steering: "same_run" });
    await composerWhileRunning();
    const row = screen.getByRole("radiogroup", { name: "When to send a follow-up" }).parentElement!;
    // jsdom is not macOS: the shared shortcut helper shows the Ctrl forms.
    expect(row.textContent).toBe("Steer now Ctrl+Enter | Queue Enter · Steer: next tool step · Queue: after turn.");
    expect(document.querySelectorAll('[role="radiogroup"][aria-label="When to send a follow-up"]')).toHaveLength(1);
  });

  // Fault: a run that can't take steering still let Ctrl+Enter send, or hid why Steer is off.
  it("disables Steer now with the reason, keeps the per-row Steer off, and Ctrl+Enter sends nothing", async () => {
    const server = runningChatServer();
    const editor = await composerWhileRunning();
    expect(screen.getByRole("radio", { name: "Steer now" })).toBeDisabled();
    expect(screen.getByText("This run can't be steered. Queue: after turn.")).toBeInTheDocument();

    fireEvent.change(editor, { target: { value: "Steer this please" } });
    ctrlEnter(editor);
    await settle();
    expect(server.queuePosts()).toHaveLength(0);
    expect(server.steerPosts()).toHaveLength(0);
    expect(server.directTurnPosts()).toHaveLength(0);
    expect(editor).toHaveValue("Steer this please");

    fireEvent.keyDown(editor, { key: "Enter" });
    const queue = await screen.findByRole("region", { name: "Queued turns" });
    expect(within(queue).getByRole("button", { name: "Steer Steer this please" })).toBeDisabled();
  });

  // Fault: steering took Ctrl+Enter from a waiting tool approval (4.2 dock), so the run stayed blocked.
  it("lets a waiting approval take Ctrl+Enter before steering", async () => {
    const server = runningChatServer({ steering: "same_run", approval: true });
    const editor = await composerWhileRunning();
    await waitFor(() => expect(document.querySelector("[data-chat-approval-dock] #tool-approval-approval_cmd")).not.toBeNull());
    fireEvent.change(editor, { target: { value: "Not yet" } });
    ctrlEnter(editor);
    await waitFor(() => expect(server.approvalPosts()).toHaveLength(1));
    await settle();
    expect(server.queuePosts()).toHaveLength(0);
    expect(server.steerPosts()).toHaveLength(0);
    expect(editor).toHaveValue("Not yet");
  });

  // Fault: the steer key handling changed Ctrl+Enter for a Chat with no active run.
  it("keeps Ctrl+Enter's existing send with no active run, and shows no switch", async () => {
    const catalog = createCanonicalProviderCatalogFixture();
    vi.stubGlobal("fetch", vi.fn(async (url: string) => url.includes("/api/chat-providers") ? Response.json(catalog) : new Promise<Response>(() => {})));
    const submitMessage = vi.fn(async () => true);
    const chat = { messages: [{ id: "msg_done", role: "user", content: "Earlier request", timestamp: 1000 }], conversations: [], busy: false,
      connected: true, sessionId: "chat_idle", boundProviderInstanceId: "codex_fixture", newChat: vi.fn(), switchConversation: vi.fn(), submitMessage,
      setChatProject: vi.fn() } as unknown as import("../../shell/src/hooks/useChatState").ChatState;
    render(<WebChatTabSurface chat={chat} active visible />);
    const editor = () => screen.getByRole("textbox", { name: "Message chat" });
    await waitFor(() => expect(within(document.querySelector<HTMLElement>('[data-slot="prompt-input-toolbar"]')!).getByRole("button", { name: "Send" })).toBeInTheDocument());
    fireEvent.change(editor(), { target: { value: "Run it again" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
    ctrlEnter(editor());
    await waitFor(() => expect(submitMessage).toHaveBeenCalledOnce());
    expect(submitMessage.mock.calls[0]?.[2]).not.toHaveProperty("steerActiveRun");
    expect(screen.queryByRole("radiogroup", { name: "When to send a follow-up" })).toBeNull();
  });
});
