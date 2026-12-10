// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CanonicalProviderCatalogSchema, type CanonicalChatDetailResponse, type CanonicalChatMessage } from "@matrix-os/contracts";
import type { ChatState } from "../../shell/src/hooks/useChatState";
import { chatReplyRuns } from "../../packages/ui/src/chat/chat-reply-runs";
import { createCanonicalChatFixture } from "../contracts/fixtures/canonical-chat";

// Figma 34.12 / 3b.3: under a settled reply in the Web Studio Chat tab, the copy glyph and "<model> · <run time>",
// the model named as the picker names it and the time from the canonical run. Classic Chat has no meta row.
const flag = vi.hoisted(() => ({ value: true as boolean | null }));
vi.mock("@clerk/nextjs", () => ({ useOrganization: () => ({ organization: null }), useAuth: () => ({ userId: null, sessionId: null }) }));
vi.mock("../../shell/src/components/chat-provider-onboarding", () => ({ ChatProviderOnboarding: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("../../shell/src/components/chat/use-web-studio-v2-chat", () => ({ useWebStudioV2Chat: () => flag.value }));
vi.mock("../../shell/src/components/chat/web-projects", async (original) => ({
  ...await original<typeof import("../../shell/src/components/chat/web-projects")>(),
  useWebProjects: () => ({ identity: "owner", projects: [], loading: false, error: false, retry: () => {} }),
}));
const { WebChatTabSurface } = await import("../../shell/src/components/chat/WebChatTabSurface");

const catalog = CanonicalProviderCatalogSchema.parse({
  revision: "web_reply_meta",
  drivers: [{ kind: "codex", displayName: "Codex", adapterVersion: "1.0.0", capabilityClass: "coding_agent" }],
  instances: [{
    id: "codex_fixture", driverKind: "codex", displayName: "Codex", availability: "available", workspaceRequirement: "project_optional",
    models: [{ id: "gpt-5.6-sol", displayName: "GPT-5.6", availability: "available", capabilities: ["tools"], supportsVision: false, supportsToolUse: true }],
    options: [], skills: [], commands: [], setupActions: [],
    supports: { rootChat: true, resume: true, cancellation: true, attachments: ["file"], tools: [], approvals: true, userInput: false,
      worktrees: "optional", resources: ["project"], interactionModes: ["default"], permissionModes: ["supervised"] },
    defaultSelection: { instanceId: "codex_fixture", model: "gpt-5.6-sol" },
    catalogRevision: "web_reply_meta",
  }],
});

/** A completed run that took 14 s and answered with msg_answer, as the gateway returns it. */
function detail(): CanonicalChatDetailResponse {
  const { snapshot } = createCanonicalChatFixture("completed");
  const run = { ...snapshot.runs[0]!, startedAt: "2026-12-09T10:00:00.000Z", completedAt: "2026-12-09T10:00:14.000Z" };
  const answer = { id: "msg_answer", chatId: run.chatId, seq: 2, role: "assistant", state: "committed", turnId: run.turnId, runId: run.id,
    parts: [{ type: "text", text: "Fixed: the timer now resets." }], createdAt: run.startedAt } as CanonicalChatMessage;
  return { ...snapshot, runs: [run], messages: [...snapshot.messages, answer] } as unknown as CanonicalChatDetailResponse;
}

function chatState(overrides: Partial<ChatState> = {}): ChatState {
  return {
    messages: [
      { id: "msg_user", role: "user", content: "Fix the reconnect test", timestamp: 1000 },
      { id: "msg_answer", role: "assistant", content: "Fixed: the timer now resets.", timestamp: 2000, requestId: "run_fixture_completed" },
    ],
    conversations: [], busy: false, connected: true, sessionId: "chat_fixture_completed", replyRuns: chatReplyRuns(detail()),
    newChat: vi.fn(), switchConversation: vi.fn(), submitMessage: vi.fn(async () => true), setChatProject: vi.fn(),
    ...overrides,
  } as unknown as ChatState;
}

const writeText = vi.fn(async () => undefined);

beforeEach(() => {
  flag.value = true;
  window.localStorage.clear();
  writeText.mockClear();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () => Response.json(catalog)));
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Web Studio Chat reply meta (Figma 34.12)", () => {
  // Fault (QA 3b.3): the settled reply had no "copy · model · time" row, so the owner could not tell what answered.
  it("shows the run's model and time under the settled reply and copies the reply", async () => {
    const { container } = render(<WebChatTabSurface chat={chatState()} active visible computerLabel="Main computer" />);
    await waitFor(() => expect(container.querySelector("[data-chat-reply-meta]")).toHaveTextContent("GPT-5.6 · 14s"));
    fireEvent.click(screen.getByRole("button", { name: "Copy reply" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("Fixed: the timer now resets."));
  });

  // Fault: the row showed on a reply whose run is still streaming.
  it("shows no meta row while the run is still going", async () => {
    const { container } = render(<WebChatTabSurface chat={chatState({ replyRuns: new Map(), busy: true })} active visible computerLabel="Main computer" />);
    await waitFor(() => expect(screen.getByText("Fixed: the timer now resets.")).toBeInTheDocument());
    expect(container.querySelector("[data-chat-reply-meta]")).toBeNull();
  });

  it("keeps the classic Chat without a meta row", async () => {
    flag.value = false;
    const { container } = render(<WebChatTabSurface chat={chatState()} active visible />);
    await waitFor(() => expect(screen.getByText("Fixed: the timer now resets.")).toBeInTheDocument());
    expect(container.querySelector("[data-chat-reply-meta]")).toBeNull();
  });
});
