// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CanonicalProviderCatalogSchema } from "@matrix-os/contracts";
import type { ChatState } from "../../shell/src/hooks/useChatState";

// Figma 83.5 Plan card in the Web Studio Chat tab: the latest completed Plan run's reply shows as the Plan card, with
// the only Approve plan; Approve sends the Act-mode follow-up, ⌘↵ (Ctrl+↵) on the card approves, Edit puts the plan in
// the composer, Keep planning focuses it. A waiting tool approval keeps ⌘↵ in the composer.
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
  revision: "web_plan_card",
  drivers: [{ kind: "claude_code", displayName: "Claude", adapterVersion: "1.0.0", capabilityClass: "coding_agent" }],
  instances: [{
    id: "claude_default", driverKind: "claude_code", displayName: "Claude", availability: "available", workspaceRequirement: "project_optional",
    models: [{ id: "opus-5", displayName: "Opus 5", availability: "available", capabilities: ["tools"], supportsVision: false, supportsToolUse: true }],
    options: [], skills: [], commands: [], setupActions: [],
    supports: { rootChat: true, resume: true, cancellation: true, attachments: ["file"], tools: [], approvals: true, userInput: false,
      worktrees: "optional", resources: ["project"], interactionModes: ["default", "review"], permissionModes: ["supervised"] },
    defaultSelection: { instanceId: "claude_default", model: "opus-5" },
    catalogRevision: "web_plan_card",
  }],
});

const PLAN = "## Reconnect fix\n\n1. Read reconnect.ts\n2. Add a backoff test\n3. Fix the timer";

function chatState(overrides: Partial<ChatState> = {}): ChatState {
  return {
    messages: [
      { id: "msg_user", role: "user", content: "Plan the reconnect fix", timestamp: 1000 },
      { id: "msg_plan", role: "assistant", content: PLAN, timestamp: 2000 },
    ],
    conversations: [], busy: false, connected: true, sessionId: "chat_plan", planAwaitingApproval: true,
    newChat: vi.fn(), switchConversation: vi.fn(), submitMessage: vi.fn(async () => true), setChatProject: vi.fn(), submitApproval: vi.fn(async () => true),
    ...overrides,
  } as unknown as ChatState;
}

function composerTextarea(container: HTMLElement) {
  return container.querySelector<HTMLTextAreaElement>('[data-slot="chat-composer"] textarea')!;
}

async function planCard() {
  return screen.findByRole("region", { name: "Plan: Reconnect fix" }, { timeout: 3000 });
}

beforeEach(() => {
  flag.value = true;
  window.localStorage.clear();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () => Response.json(catalog)));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Web Studio Chat plan card (Figma 83.5)", () => {
  it("shows the Plan mode notice above the transcript while the composer is in Plan mode", async () => {
    render(<WebChatTabSurface chat={chatState({ planAwaitingApproval: false })} active visible />);
    expect(screen.queryByRole("status", { name: "Plan mode" })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Plan mode" }));
    const planModeNotice = screen.getByRole("status", { name: "Plan mode" });
    expect(planModeNotice).toHaveTextContent("Matrix plans first and asks before changing anything");
    expect(planModeNotice.compareDocumentPosition(screen.getByText("Plan the reconnect fix")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Plan mode ·/ }));
    expect(screen.queryByRole("status", { name: "Plan mode" })).toBeNull();
  });

  // Fault: the plan stayed a plain reply, the steps were lost, or a second Approve stayed in the composer.
  it("shows the plan reply as the Plan card with its steps and the only Approve plan", async () => {
    const chat = chatState();
    render(<WebChatTabSurface chat={chat} active visible computerLabel="Main computer" />);
    const card = await planCard();
    expect(within(card).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["1Read reconnect.ts", "2Add a backoff test", "3Fix the timer"]);
    expect(within(card).getByText("Reconnect fix · 3 steps")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Plan mode" })).toBeInTheDocument());
    expect(screen.getAllByRole("button", { name: /^Approve plan/ })).toHaveLength(1);
    fireEvent.click(within(card).getByRole("button", { name: /^Approve plan/ }));
    await waitFor(() => expect(chat.submitMessage).toHaveBeenCalledWith("Go ahead with the plan.", undefined, expect.objectContaining({ interactionMode: "default" })));
  });

  // Fault: ⌘↵ on the card did nothing, or fired twice.
  it("approves once with Ctrl+Enter from inside the card", async () => {
    const chat = chatState();
    render(<WebChatTabSurface chat={chat} active visible computerLabel="Main computer" />);
    const card = await planCard();
    await waitFor(() => expect(screen.getByRole("button", { name: "Plan mode" })).toBeInTheDocument());
    fireEvent.keyDown(within(card).getByRole("button", { name: "Edit plan" }), { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(chat.submitMessage).toHaveBeenCalledTimes(1));
    expect(chat.submitMessage).toHaveBeenCalledWith("Go ahead with the plan.", undefined, expect.objectContaining({ interactionMode: "default" }));
  });

  // Fault: Edit or Keep planning left the composer untouched.
  it("puts the plan in the composer on Edit and focuses the composer on Keep planning", async () => {
    const { container } = render(<WebChatTabSurface chat={chatState()} active visible computerLabel="Main computer" />);
    const card = await planCard();
    fireEvent.click(within(card).getByRole("button", { name: "Keep planning" }));
    expect(document.activeElement).toBe(composerTextarea(container));
    fireEvent.click(within(card).getByRole("button", { name: "Edit plan" }));
    await waitFor(() => expect(composerTextarea(container).value).toBe(PLAN));
    expect(document.activeElement).toBe(composerTextarea(container));
    expect(within(card).getByRole("button", { name: /^Approve plan/ })).toBeDisabled();
    expect(within(card).getByRole("status")).toHaveTextContent("Send or clear your draft first");
  });

  // Fault: with a tool approval waiting, ⌘↵ in the composer approved the plan too (double fire).
  it("leaves ⌘↵ in the composer to a waiting tool approval", async () => {
    const chat = chatState({ messages: [
      ...chatState().messages,
      { id: "msg_approval", role: "system", content: "Run a command", timestamp: 3000, metadata: {
        canonicalApproval: { runId: "run_test", approvalId: "approval_cmd", title: "Run a command", description: "bun run test",
          risk: "high", allowedDecisions: ["approve", "decline", "cancel"], pending: true },
      } },
    ] as ChatState["messages"] });
    const { container } = render(<WebChatTabSurface chat={chat} active visible computerLabel="Main computer" />);
    await waitFor(() => expect(container.querySelector("[data-chat-approval-dock] #tool-approval-approval_cmd")).not.toBeNull());
    await waitFor(() => expect(screen.getByRole("button", { name: "Plan mode" })).toBeInTheDocument());
    fireEvent.keyDown(composerTextarea(container), { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(chat.submitApproval).toHaveBeenCalledWith("run_test", "approval_cmd", "approve", undefined));
    expect(chat.submitMessage).not.toHaveBeenCalled();
  });

  it("keeps the classic Chat's plan reply as a plain reply", async () => {
    flag.value = false;
    render(<WebChatTabSurface chat={chatState()} active visible computerLabel="Main computer" />);
    await screen.findByText("Fix the timer");
    expect(screen.queryByRole("region", { name: "Plan: Reconnect fix" })).toBeNull();
  });
});
