// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatState } from "../../shell/src/hooks/useChatState";

// Figma 4.2 Studio/Approval in the Web Studio Chat tab: the waiting approval docks above the composer with the run's
// "in <project> · <computer>" caption, and ⌘↵ (Ctrl+↵) in the real composer approves it. The classic Chat is unchanged.
const flag = vi.hoisted(() => ({ value: true as boolean | null }));
vi.mock("@clerk/nextjs", () => ({ useOrganization: () => ({ organization: null }), useAuth: () => ({ userId: null, sessionId: null }) }));
vi.mock("../../shell/src/components/chat-provider-onboarding", () => ({ ChatProviderOnboarding: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("../../shell/src/components/chat/use-web-studio-v2-chat", () => ({ useWebStudioV2Chat: () => flag.value }));
vi.mock("../../shell/src/components/chat/web-projects", async (original) => ({
  ...await original<typeof import("../../shell/src/components/chat/web-projects")>(),
  useWebProjects: () => ({ identity: "owner", projects: [{ id: "proj_demo", slug: "demo", name: "Demo" }], loading: false, error: false, retry: () => {} }),
}));
const { WebChatTabSurface } = await import("../../shell/src/components/chat/WebChatTabSurface");
const { WebTabSurface } = await import("../../shell/src/components/studio/WebTabSurfaces");
const { createCanonicalShellChatClient } = await import("../../shell/src/lib/canonical-chat-client");

function approvalMessage() {
  return { id: "msg_approval", role: "system" as const, content: "Run a command", timestamp: 2000, metadata: {
    canonicalApproval: { runId: "run_test", approvalId: "approval_cmd", title: "Run a command · “bun run test”", description: "bun run test",
      risk: "high", allowedDecisions: ["approve", "decline", "cancel"], pending: true },
  } };
}

function chatState(submitApproval = vi.fn(async () => true)): ChatState {
  return {
    messages: [{ id: "msg_user", role: "user", content: "Run the reconnect suite", timestamp: 1000 }, approvalMessage()],
    conversations: [], busy: false, connected: true, sessionId: "chat_demo", chatProjectId: "proj_demo", boundProviderDriverKind: "claude_code",
    newChat: vi.fn(), switchConversation: vi.fn(), submitMessage: vi.fn(async () => true), setChatProject: vi.fn(), submitApproval,
  } as unknown as ChatState;
}

beforeEach(() => {
  flag.value = true;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.localStorage.clear(); });

describe("Web Studio Chat docked approval (Figma 4.2)", () => {
  it("loads a file approval preview through the Chat's selected computer", async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ path: "src/settings.ts", truncated: false, hunks: [
      { header: "@@ -0,0 +1 @@", lines: [{ kind: "add", oldLine: null, newLine: 1, text: "studio setting" }] },
    ] }));
    const client = createCanonicalShellChatClient({ gatewayUrl: "https://computer.invalid", fetchFn });
    const submitApproval = vi.fn(async () => true);
    const chat = chatState(submitApproval);
    const message = approvalMessage();
    const pending = message.metadata.canonicalApproval;
    chat.messages = [chat.messages[0]!, { ...message, metadata: { canonicalApproval: {
      ...pending, title: "Update a file · “src/settings.ts”", description: "src/settings.ts",
    } } }];
    chat.readApprovalDiff = client.readApprovalDiff;
    const { container, rerender } = render(<WebChatTabSurface chat={chat} active visible computerLabel="Work computer" />);

    const diff = await screen.findByRole("group", { name: "Changes to src/settings.ts" });
    expect(container.querySelector("[data-chat-approval-dock]")).toContainElement(diff);
    expect(within(diff).getByText("studio setting")).toBeInTheDocument();
    const [url, options] = fetchFn.mock.calls[0]!;
    expect(new URL(String(url)).origin).toBe("https://computer.invalid");
    expect(new URL(String(url)).pathname).toBe("/api/chats/chat_demo/runs/run_test/approvals/approval_cmd/diff");
    expect(options).toMatchObject({ method: "GET", signal: expect.any(AbortSignal) });
    expect(fetchFn).toHaveBeenCalledOnce();
    const dock = container.querySelector<HTMLElement>("[data-chat-approval-dock]")!;
    fireEvent.click(within(dock).getByRole("button", { name: "Deny" }));
    await waitFor(() => expect(submitApproval).toHaveBeenCalledWith("run_test", "approval_cmd", "decline", undefined));
    rerender(<WebChatTabSurface chat={chat} active={false} visible={false} computerLabel="Work computer" />);
    expect(screen.queryByRole("group", { name: "Changes to src/settings.ts" })).toBeNull();
    rerender(<WebChatTabSurface chat={{ ...chat, messages: [chat.messages[0]!, approvalMessage()] }} active visible computerLabel="Work computer" />);
    expect(await screen.findByText("claude wants to run a command")).toBeInTheDocument();
    expect(fetchFn).toHaveBeenCalledOnce();
  });

  // Fault: the card stayed in the transcript, lost the run context, or the dock sat away from the composer.
  it("docks the waiting approval above the composer with the project and computer caption", async () => {
    const { container } = render(<WebChatTabSurface chat={chatState()} active visible computerLabel="Main computer" />);
    const dock = await waitFor(() => {
      const element = container.querySelector<HTMLElement>("[data-chat-approval-dock]");
      expect(element?.querySelector("#tool-approval-approval_cmd") ?? null).not.toBeNull();
      return element!;
    });
    expect(within(dock).getByText("in Demo · Main computer")).toBeInTheDocument();
    const composer = container.querySelector('[data-slot="chat-composer"]')!;
    expect(dock.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const marker = screen.getByRole("button", { name: "Waiting for your approval below" });
    expect(screen.getByText("Run the reconnect suite").compareDocumentPosition(marker) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText("Waiting for you · Run a command")).toBeNull();
  });

  // Fault (QA :3890): Studio's Chat tab never passed the computer to the Chat, so the card had no caption, and the
  // card named no agent. Rendered through the tab surface Web Studio mounts, not the Chat alone.
  it("captions the card with the project and computer and names the chat's agent from the Studio tab", async () => {
    const win = { id: "win_chat", title: "Chat", path: "__chat__" } as Parameters<typeof WebTabSurface>[0]["win"];
    const { container } = render(<WebTabSurface win={win} chat={chatState()} active computerLabel="Main computer" />);
    const dock = await waitFor(() => {
      const element = container.querySelector<HTMLElement>("[data-chat-approval-dock]");
      expect(element?.querySelector("#tool-approval-approval_cmd") ?? null).not.toBeNull();
      return element!;
    });
    expect(within(dock).getByText("in Demo · Main computer")).toBeInTheDocument();
    expect(within(dock).getByText("claude wants to run a command")).toBeInTheDocument();
    expect(within(dock).getByText("bun run test").tagName).toBe("CODE");
    expect(within(dock).getByRole("button", { name: "Approve" })).toBeInTheDocument();
    expect(within(dock).getByRole("button", { name: "Deny" })).toBeInTheDocument();
  });

  // Fault: the composer selector missed the real Web composer, so ⌘↵ sent the draft instead of approving.
  it("approves from the real composer with Ctrl+Enter", async () => {
    const submitApproval = vi.fn(async () => true);
    const { container } = render(<WebChatTabSurface chat={chatState(submitApproval)} active visible computerLabel="Main computer" />);
    await waitFor(() => expect(container.querySelector("[data-chat-approval-dock] #tool-approval-approval_cmd")).not.toBeNull());
    const textarea = container.querySelector<HTMLTextAreaElement>('[data-slot="chat-composer"] textarea')!;
    fireEvent.keyDown(textarea, { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(submitApproval).toHaveBeenCalledWith("run_test", "approval_cmd", "approve", undefined));
  });

  it("keeps the classic Chat's approval inline, without a caption or dock", async () => {
    flag.value = false;
    const { container } = render(<WebChatTabSurface chat={chatState()} active visible computerLabel="Main computer" />);
    const card = await waitFor(() => {
      const element = document.getElementById("tool-approval-approval_cmd");
      expect(element).not.toBeNull();
      return element!;
    });
    expect(container.querySelector("[data-chat-approval-dock]")).toBeNull();
    expect(screen.queryByRole("button", { name: "Waiting for your approval below" })).toBeNull();
    expect(within(card).queryByText(/in Demo/)).toBeNull();
    expect(screen.getByText("Waiting for you · Run a command")).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Allow once" })).toBeInTheDocument();
    expect(within(card).queryByText("claude wants to run a command")).toBeNull();
  });
});
