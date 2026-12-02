// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CanonicalChatTransportFrameSchema, type RoutineChatOriginView } from "@matrix-os/contracts";
import { createSharedCanonicalChatEventSource } from "@matrix-os/ui";
import { ChatApp } from "../../shell/src/components/ChatApp";
import { createCanonicalShellChatClient } from "../../shell/src/lib/canonical-chat-client";
import { createCanonicalChatFixture } from "../contracts/fixtures/canonical-chat";

vi.mock("@clerk/nextjs", () => ({ useOrganization: () => ({ organization: null }), useAuth: () => ({ userId: null, sessionId: null }) }));
vi.mock("../../shell/src/components/chat-provider-onboarding", () => ({ ChatProviderOnboarding: ({ children }: { children: React.ReactNode }) => <>{children}</> }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it("uses the existing Web Chat stream to show and update the first approval in its original turn", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  const { snapshot, providerCatalog } = createCanonicalChatFixture("completed");
  const chatId = snapshot.chat.id;
  const anchorMessageId = "msg_request";
  const approval = {
    sourceChatId: chatId, anchorMessageId,
    interaction: {
      interactionId: "in_source_events", chatId: "chat_executor", agentId: "bot_0123456789abcdef", taskId: "task_0123456789abcdef",
      kind: "approval", blocking: true, status: "pending", revision: 1, expiresAt: "2099-01-01T00:00:00.000Z",
      payload: { kind: "approval", tool: "routine.activate", audience: "direct", policyRevision: 1, argsDigest: "a".repeat(64),
        preview: JSON.stringify({ proposal: { name: "Event stream schedule", prompt: "Reply here.",
          schedule: { kind: "once", at: "2099-01-01T00:00:00.000Z" },
          selection: { instanceId: "matrix_chatgpt_plan", model: "gpt-6-luna" }, authorizedEffects: ["read"] },
        source: { accountId: "account_fixture", computerId: "computer_fixture", grantRevision: 1, definitionRevision: 1 } }) },
    },
  } as const;
  let view: RoutineChatOriginView = { sourceChatId: chatId, pending: [], deliveries: [], deliveryPending: false, hasMore: false };
  let sink!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start(controller) { sink = controller; } });
  const open = vi.fn(() => new Response(stream, { headers: { "Content-Type": "text/event-stream" } }));
  let temporarilyUnavailable = false;
  const read = vi.fn(() => temporarilyUnavailable ? Response.json({}, { status: 503 }) : Response.json(view));
  const fetcher = vi.fn(async (input: string | URL | Request) => {
    const path = new URL(String(input), "https://matrix.test");
    if (path.pathname === "/api/chats/events") return open();
    if (path.pathname === `/api/chats/${chatId}/routine-origin`) {
      expect(path.searchParams.get("timeline")).toBe("3");
      return read();
    }
    if (path.pathname === `/api/chats/${chatId}/bot`) return Response.json({ agentId: null });
    if (path.pathname === "/api/chat-providers") return Response.json(providerCatalog);
    if (path.pathname === "/api/chat-agents") return Response.json({ enabled: true, agents: [] });
    return Response.json({}, { status: 404 });
  });
  vi.stubGlobal("fetch", fetcher);
  const client = createCanonicalShellChatClient({ gatewayUrl: "https://matrix.test" });
  const events = createSharedCanonicalChatEventSource({ openStream: options => client.openEventStream(options) });
  const emit = (data: unknown) => sink.enqueue(new TextEncoder().encode(
    `data: ${JSON.stringify(CanonicalChatTransportFrameSchema.parse(data))}\n\n`,
  ));
  const publish = (eventType: "interaction.requested" | "interaction.resolved", cursor: number) => emit({
    type: "chat.event", event: { chatId, eventType, cursor, revision: 1, createdAt: "2026-11-29T00:00:00.000Z" },
  });

  try {
    render(<ChatApp messages={[
      { id: anchorMessageId, role: "user", content: "Schedule a reply", timestamp: 1 },
      { id: "msg_proposal", role: "assistant", content: "The task is ready for review", timestamp: 2 },
      { id: "msg_later", role: "user", content: "A later conversation", timestamp: 3 },
    ]} busy={false} connected sessionId={chatId} conversations={[]} agentClient={client.agents}
      routineOriginEvents={events} routineOriginChat={snapshot.chat} navigationFresh isCurrentAuthority={() => true}
      onSubmit={vi.fn()} onNewChat={vi.fn()} onSwitchConversation={vi.fn()} />);
    await act(async () => {
      await events.start();
      emit({ type: "chat.stream.attached" });
      emit({ type: "chat.replay.end" });
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(read).toHaveBeenCalledTimes(1);
    view = { ...view, pending: [approval] };
    temporarilyUnavailable = true;
    await act(async () => { publish("interaction.requested", 1); await vi.advanceTimersByTimeAsync(100); });
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: "Approve schedule" })).toBeNull();
    temporarilyUnavailable = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    const card = screen.getByRole("region", { name: "Schedule Event stream schedule" });
    expect(within(card).getByRole("button", { name: "Approve schedule" })).toBeTruthy();
    expect(card.compareDocumentPosition(screen.getByText("A later conversation")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    view = { ...view, pending: [], history: [{ ...approval, decision: "approve",
      interaction: { ...approval.interaction, status: "resolved", revision: 2 } }] };
    await act(async () => { publish("interaction.resolved", 2); await vi.advanceTimersByTimeAsync(10_000); });
    expect(within(card).getByText("Approved", { exact: true })).toBeTruthy();
    expect(within(card).queryByRole("button", { name: "Approve schedule" })).toBeNull();
    expect(read).toHaveBeenCalledTimes(4);
    expect(open).toHaveBeenCalledTimes(1);
  } finally { events.dispose(); }
});
