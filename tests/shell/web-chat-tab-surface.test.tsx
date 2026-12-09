// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CanonicalProviderCatalogSchema } from "@matrix-os/contracts";
import type { ChatState } from "../../shell/src/hooks/useChatState";

const flag = vi.hoisted(() => ({ value: true as boolean | null }));
vi.mock("@clerk/nextjs", () => ({ useOrganization: () => ({ organization: null }), useAuth: () => ({ userId: null, sessionId: null }) }));
vi.mock("../../shell/src/components/chat-provider-onboarding", () => ({ ChatProviderOnboarding: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("../../shell/src/components/chat/use-web-studio-v2-chat", () => ({ useWebStudioV2Chat: () => flag.value }));
vi.mock("../../shell/src/components/chat/web-projects", async (original) => ({
  ...await original<typeof import("../../shell/src/components/chat/web-projects")>(),
  useWebProjects: () => ({ identity: "owner", projects: [{ id: "proj_demo", slug: "demo", name: "Demo" }], loading: false, error: false, retry: () => {} }),
}));
const { WebChatTabSurface } = await import("../../shell/src/components/chat/WebChatTabSurface");

function catalog() {
  return CanonicalProviderCatalogSchema.parse({
    revision: "catalog_tab",
    drivers: [{ kind: "pi", displayName: "Pi", adapterVersion: "1.0.0", capabilityClass: "coding_agent" }],
    instances: [{
      id: "pi_default", driverKind: "pi", displayName: "Pi", availability: "available", workspaceRequirement: "project_optional",
      models: [{ id: "anthropic:claude-sonnet-5", displayName: "Claude Sonnet 5", availability: "available",
        capabilities: ["reasoning", "tools"], supportsVision: false, supportsToolUse: true }],
      options: [], skills: [], commands: [], setupActions: [],
      supports: { rootChat: true, resume: true, cancellation: true, attachments: ["structured_ref"], tools: [], approvals: false,
        userInput: false, worktrees: "optional", resources: ["project"], interactionModes: ["default", "plan"], permissionModes: ["supervised", "full_access"] },
      defaultSelection: { instanceId: "pi_default", model: "anthropic:claude-sonnet-5" }, catalogRevision: "catalog_tab",
    }],
  });
}

function chatState(overrides: Partial<ChatState> = {}): ChatState {
  return {
    messages: [], conversations: [], busy: false, connected: true, sessionId: undefined,
    newChat: vi.fn(), switchConversation: vi.fn(), submitMessage: vi.fn(async () => true), setChatProject: vi.fn(),
    ...overrides,
  } as unknown as ChatState;
}

beforeEach(() => {
  flag.value = true;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.localStorage.clear(); });

describe("Web Studio Chat tab surface (Figma 3b.2)", () => {
  // Fault: the Studio Chat tab rendered the standalone Chat rail beside Studio's own sidebar (double sidebar).
  it("shows no inner Chat rail: Studio's sidebar owns navigation and New chat", () => {
    const { container } = render(<WebChatTabSurface chat={chatState()} active visible />);
    expect(container.querySelector("aside")).toBeNull();
    expect(screen.queryByRole("button", { name: "Archived" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Search/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Open Chat sidebar" })).toBeNull();
    expect(screen.queryByTitle("New chat")).toBeNull();
  });

  // Fault: the tab used the legacy Web composer, so the Studio palette and 3b.2 controls never applied.
  it("renders the Studio composer: placeholder, attach and @, a mic, and the Studio palette hooks", () => {
    const { container } = render(<WebChatTabSurface chat={chatState()} active visible />);
    expect(container.querySelector('[data-slot="shared-chat-surface"]')).not.toBeNull();
    const composer = container.querySelector<HTMLElement>('.matrix-chat-composer[data-studio-chat]');
    expect(composer).not.toBeNull();
    const scope = within(composer!);
    expect(scope.getByRole("textbox", { name: "Message chat" })).toHaveAttribute("placeholder", "Ask anything. @ files, / commands");
    expect(scope.getByRole("button", { name: "Attach files" })).toBeInTheDocument();
    expect(scope.getByRole("button", { name: "Add context" })).toBeInTheDocument();
    // jsdom has no microphone capture, so the mic keeps its place and says why it cannot listen.
    expect(scope.getByRole("button", { name: "Dictation unavailable" })).toBeDisabled();
    expect(screen.queryByText(/connect a harness to send/)).toBeNull();
  });

  it("puts @ in the draft so the mention picker opens", () => {
    render(<WebChatTabSurface chat={chatState()} active visible />);
    fireEvent.click(screen.getByRole("button", { name: "Add context" }));
    expect(screen.getByRole("textbox", { name: "Message chat" })).toHaveValue("@");
  });

  it("shows the Studio new-chat content with its three starters", () => {
    render(<WebChatTabSurface chat={chatState()} active visible />);
    expect(screen.getByRole("heading", { name: "What should we build?" })).toBeInTheDocument();
    for (const starter of ["Fix failing tests", "Explain this repo", "Review my last PR"]) {
      expect(screen.getByRole("button", { name: starter })).toBeInTheDocument();
    }
    fireEvent.click(screen.getByRole("button", { name: "Explain this repo" }));
    expect(screen.getByRole("textbox", { name: "Message chat" })).toHaveValue("Explain this repo");
  });

  it("names the project in the heading and offers a chat without it", () => {
    const chat = chatState({ chatProjectId: "proj_demo" });
    render(<WebChatTabSurface chat={chat} active visible />);
    expect(screen.getByRole("heading", { name: "What should we build in Demo?" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "or start a chat without a project" }));
    expect(chat.setChatProject).toHaveBeenCalledWith(null);
  });

  // Fault: the permission mode sat in the composer toolbar instead of the context row under the card.
  it("shows the permission mode in the context row once a runnable route is selected", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(catalog())));
    render(<WebChatTabSurface chat={chatState()} active visible computerLabel="Main computer" />);
    const row = await screen.findByTestId("composer-context-row");
    await waitFor(() => expect(within(row).getByRole("button", { name: /Permission mode/ })).toHaveTextContent("Supervised"));
    expect(within(row).getByText("Main computer")).toBeInTheDocument();
    const toolbar = document.querySelector<HTMLElement>('[data-slot="prompt-input-toolbar"]')!;
    expect(within(toolbar).queryByRole("button", { name: /Permission mode/ })).toBeNull();
  });

  it("keeps message actions and the transcript menu in an open chat", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(<WebChatTabSurface chat={chatState({ sessionId: "chat_tab", messages: [{ id: "msg_tab", role: "user", content: "Inspect this run", timestamp: 1000 }] })} active visible />);
    expect(document.querySelector('.matrix-chat-composer[data-studio-chat]')).not.toBeNull();
    fireEvent.contextMenu(screen.getByText("Inspect this run"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Copy chat ID" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("chat_tab"));
  });

  // Fail closed: with the flag off or still loading, the tab shows today's Chat exactly.
  it.each([false, null])("renders the legacy Chat with its rail when the flag is %s", (value) => {
    flag.value = value;
    const { container } = render(<WebChatTabSurface chat={chatState()} active visible />);
    expect(container.querySelector("aside")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Archived" })).toBeInTheDocument();
    expect(container.querySelector('[data-slot="shared-chat-surface"]')).toBeNull();
    expect(container.querySelector('.matrix-chat-composer[data-studio-chat]')).toBeNull();
  });
});
