// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { CanonicalChatDetailResponse, CanonicalChatSafeError } from "@matrix-os/contracts";
import { createCanonicalChatFixture } from "../contracts/fixtures/canonical-chat.js";

const fork = vi.fn(async (_chatId: string, _input: unknown) => ({ record: { chat: { id: "chat_forked_recovery" } } }));
vi.mock("@clerk/nextjs", () => ({ useOrganization: () => ({ organization: null }), useAuth: () => ({ userId: null, sessionId: null }) }));
vi.mock("@/hooks/useSocket", () => ({ useSocket: () => ({ connected: true }) }));
vi.mock("../../shell/src/components/chat-provider-onboarding", () => ({ ChatProviderOnboarding: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("../../shell/src/components/chat/use-web-studio-v2-chat", () => ({ useWebStudioV2Chat: () => true }));
const client = {
  fork, latestRewind: async () => null, memoryLearning: async () => ({ learning: "on", shared: false }),
  sideChat: { get: async () => null, create: async () => null, ask: async () => null },
};
vi.mock("../../shell/src/components/chat/web-ws5-chat-client", async (importOriginal) => ({
  ...(await importOriginal<object>()), webWs5ChatClient: () => client,
}));
const { ChatApp } = await import("../../shell/src/components/ChatApp");
const { projectCanonicalTranscript } = await import("../../shell/src/lib/canonical-chat-terminal-notices");
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function failedDetail(error: CanonicalChatSafeError): CanonicalChatDetailResponse {
  const { snapshot } = createCanonicalChatFixture("failed");
  const { project, activeRun, providerBinding, ...chat } = snapshot.chat;
  return {
    record: { chat, projectId: project?.projectId, activeRun, providerBinding }, messages: snapshot.messages,
    turns: snapshot.turns, runs: snapshot.runs, activities: [{ id: "act_failure", chatId: snapshot.chat.id,
      runId: snapshot.runs[0]!.id, sequence: 1, occurredAt: snapshot.chat.updatedAt, type: "run.error", error }],
  };
}

// Fault (Codex P1-10, spec 2783 R1): a provider-locked chat offered only "New chat", losing the conversation.
it("forks a provider-locked chat and opens the fork", async () => {
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  const detail = failedDetail({ code: "provider_instance_locked", safeMessage: "Locked.", retryable: false, recoveryActions: ["fork_chat", "start_new_chat"] });
  const onSwitchConversation = vi.fn();
  render(<ChatApp messages={projectCanonicalTranscript(detail)} busy={false} connected sessionId={detail.record.chat.id}
    conversations={[]} onSubmit={vi.fn()} onNewChat={vi.fn()} onSwitchConversation={onSwitchConversation} />);
  fireEvent.click(screen.getByRole("button", { name: /^Fork with another model/ }));
  await waitFor(() => expect(onSwitchConversation).toHaveBeenCalledWith("chat_forked_recovery"));
  expect(fork).toHaveBeenCalledWith(detail.record.chat.id, expect.objectContaining({ clientRequestId: expect.stringMatching(/^req_fork_/) }));
  expect(screen.getByRole("button", { name: /^New chat .*could not finish/ })).toBeTruthy();
});
