// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CanonicalProviderCatalogSchema } from "@matrix-os/contracts";
import type { ChatState } from "../../shell/src/hooks/useChatState";
import { MasterChatsChromeProvider, requestChatAction } from "@matrix-os/ui";

const flag = vi.hoisted(() => ({ value: true as boolean | null }));
vi.mock("@clerk/nextjs", () => ({ useOrganization: () => ({ organization: null }), useAuth: () => ({ userId: null, sessionId: null }) }));
vi.mock("../../shell/src/components/chat-provider-onboarding", () => ({ ChatProviderOnboarding: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("../../shell/src/components/chat/use-web-studio-v2-chat", () => ({ useWebStudioV2Chat: () => flag.value }));
vi.mock("../../shell/src/components/chat/web-projects", async (original) => ({
  ...await original<typeof import("../../shell/src/components/chat/web-projects")>(),
  useWebProjects: () => ({ identity: "owner", projects: [{ id: "proj_demo", slug: "demo", name: "Demo" }], loading: false, error: false, retry: () => {} }),
}));
const { WebChatTabSurface } = await import("../../shell/src/components/chat/WebChatTabSurface");
const { WebChatTabChromeContext } = await import("../../shell/src/components/chat/web-chat-tab-chrome");
type ChromeSpec = import("../../shell/src/components/chat/web-chat-tab-chrome").WebChatTabChromeSpec;

/** WS-3's host in miniature: keeps the published spec in state and renders the one subheader above the tab. */
function FakeChromeHost({ calls, children }: { calls: Array<ChromeSpec | null>; children: React.ReactNode }) {
  const [spec, setSpec] = React.useState<ChromeSpec | null>(null);
  const host = React.useMemo(() => ({ setChrome: (next: ChromeSpec | null) => { calls.push(next); setSpec(next); } }), [calls]);
  return <WebChatTabChromeContext.Provider value={host}>
    <header data-testid="host-subheader">
      <div data-testid="host-title">{spec ? spec.title : "New chat"}</div>
      {spec?.context ? <span data-testid="host-context">{spec.context}</span> : null}
      <div data-testid="host-actions">{spec?.rightActions}</div>
    </header>
    {children}
  </WebChatTabChromeContext.Provider>;
}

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

  it("keeps the Studio composer to one line until the draft needs more room", () => {
    render(<WebChatTabSurface chat={chatState()} active visible />);
    const editor = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message chat" });
    const height = vi.spyOn(editor, "scrollHeight", "get");
    try {
      expect(editor.style.height).toBe("22px");
      height.mockReturnValue(66);
      fireEvent.change(editor, { target: { value: "one\ntwo\nthree" } });
      expect(editor.style.height).toBe("66px");
      height.mockReturnValue(22);
      fireEvent.change(editor, { target: { value: "" } });
      expect(editor.style.height).toBe("22px");
    } finally {
      height.mockRestore();
    }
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
    await waitFor(() => expect(within(row).getByRole("button", { name: /Permission mode/ })).toHaveTextContent("Ask before commands"));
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

  describe("subheader published to the Studio host (Figma 3b.2 3036:1299, D38)", () => {
    const openChat = (overrides: Partial<ChatState> = {}) => chatState({
      sessionId: "chat_tab", activeConversationTitle: "Plan sprint", chatProjectId: "proj_demo",
      renameConversation: vi.fn(async () => true), sideChatClient: {} as ChatState["sideChatClient"],
      messages: [{ id: "msg_tab", role: "user", content: "Plan the sprint", timestamp: 1000 }], ...overrides,
    });

    // Fault: the tab rendered its own session header under the host's, so Studio showed two subheaders.
    it("renders exactly one subheader: the host's, never ChatApp's own", () => {
      const calls: Array<ChromeSpec | null> = [];
      const { container } = render(<FakeChromeHost calls={calls}><WebChatTabSurface chat={openChat()} active visible computerLabel="Main computer" /></FakeChromeHost>);
      expect(container.querySelectorAll("header")).toHaveLength(1);
      expect(container.querySelector('[data-slot="chat-session-header"]')).toBeNull();
      expect(screen.getByTestId("host-context")).toHaveTextContent("Demo · Main computer");
    });

    it("titles a draft New chat and an open chat with its title", () => {
      const calls: Array<ChromeSpec | null> = [];
      const { rerender } = render(<FakeChromeHost calls={calls}><WebChatTabSurface chat={chatState()} active visible /></FakeChromeHost>);
      expect(screen.getByTestId("host-title")).toHaveTextContent("New chat");
      expect(calls.at(-1)).not.toBeNull();
      rerender(<FakeChromeHost calls={calls}><WebChatTabSurface chat={openChat()} active visible /></FakeChromeHost>);
      expect(within(screen.getByTestId("host-title")).getByRole("button", { name: "Rename Plan sprint" })).toHaveTextContent("Plan sprint");
    });

    it("renames the Chat from the host subheader", async () => {
      const chat = openChat();
      render(<FakeChromeHost calls={[]}><WebChatTabSurface chat={chat} active visible /></FakeChromeHost>);
      fireEvent.click(within(screen.getByTestId("host-title")).getByRole("button", { name: "Rename Plan sprint" }));
      const editor = within(screen.getByTestId("host-title")).getByRole("textbox", { name: "Rename Plan sprint" });
      fireEvent.change(editor, { target: { value: "Ship sprint" } });
      fireEvent.keyDown(editor, { key: "Enter" });
      await waitFor(() => expect(chat.renameConversation).toHaveBeenCalledWith("chat_tab", "Ship sprint", expect.any(Function)));
      await waitFor(() => expect(within(screen.getByTestId("host-title")).queryByRole("textbox")).toBeNull());
    });

    // Figma 5.1: the global master chat's thread starts with "Sees" and the host's counts.
    // Fault: the row was missing from the thread, or shown on an ordinary chat.
    it("heads the global master chat's thread with the Sees row, and no other chat's", () => {
      const value = { rows: [{ chatId: "chat_tab", scope: "global" as const, title: "Matrix · global", scopeLabel: "Master chat · sees every computer and project" }],
        sees: { computers: 2, projects: 3 }, openScope: vi.fn() };
      const view = render(<MasterChatsChromeProvider value={value}><FakeChromeHost calls={[]}><WebChatTabSurface chat={openChat()} active visible /></FakeChromeHost></MasterChatsChromeProvider>);
      const thread = view.container.querySelector<HTMLElement>("[data-chat-thread]")!;
      const sees = within(thread).getByRole("group", { name: "Master chat sees" });
      expect(sees).toHaveTextContent("Sees2 computers3 projects");
      expect(thread.firstElementChild).toBe(sees);
      view.rerender(<MasterChatsChromeProvider value={value}><FakeChromeHost calls={[]}><WebChatTabSurface chat={openChat({ sessionId: "chat_other" })} active visible /></FakeChromeHost></MasterChatsChromeProvider>);
      expect(screen.queryByRole("group", { name: "Master chat sees" })).toBeNull();
    });

    // Studio row menu Rename (Figma L10.1) opens the chat and asks its header title for the editor.
    // Fault: Rename from the sidebar opened the chat but no editor, or edited another chat's title.
    it("starts the title editor when the row menu asked to rename this chat, and only this chat", async () => {
      requestChatAction("chat_elsewhere", "rename");
      const first = render(<FakeChromeHost calls={[]}><WebChatTabSurface chat={openChat()} active visible /></FakeChromeHost>);
      expect(within(screen.getByTestId("host-title")).getByRole("button", { name: "Rename Plan sprint" })).toBeInTheDocument();
      first.unmount();
      requestChatAction("chat_tab", "rename");
      render(<FakeChromeHost calls={[]}><WebChatTabSurface chat={openChat()} active visible /></FakeChromeHost>);
      expect(await within(screen.getByTestId("host-title")).findByRole("textbox", { name: "Rename Plan sprint" })).toHaveValue("Plan sprint");
    });

    it("puts sharing, the inspector toggle and Offline in the host's right actions", () => {
      render(<FakeChromeHost calls={[]}><WebChatTabSurface chat={openChat({ connected: false })} active visible /></FakeChromeHost>);
      const actions = within(screen.getByTestId("host-actions"));
      expect(actions.getByRole("button", { name: "Share" })).toBeInTheDocument();
      expect(actions.getByRole("button", { name: "Toggle chat inspector" })).toHaveAttribute("aria-expanded", "false");
      expect(actions.getByText("Offline")).toBeInTheDocument();
    });

    // Fault: a spec rebuilt every render re-rendered the host, which re-rendered the tab, which published again.
    it("publishes a bounded number of times across re-renders and clears the host on unmount", () => {
      const calls: Array<ChromeSpec | null> = [];
      const chat = openChat();
      const { rerender, unmount } = render(<FakeChromeHost calls={calls}><WebChatTabSurface chat={chat} active visible /></FakeChromeHost>);
      for (let i = 0; i < 4; i += 1) rerender(<FakeChromeHost calls={calls}><WebChatTabSurface chat={{ ...chat }} active visible /></FakeChromeHost>);
      expect(calls.length).toBeGreaterThan(0);
      expect(calls.length).toBeLessThanOrEqual(3);
      expect(calls.every((spec) => spec !== null)).toBe(true);
      unmount();
      expect(calls.at(-1)).toBeNull();
    });

    // Without a host (standalone Web Chat, or a tab outside Studio) the Chat keeps its own header.
    it("keeps ChatApp's own header when no host is present", () => {
      const { container } = render(<WebChatTabSurface chat={openChat()} active visible />);
      const header = container.querySelector<HTMLElement>('[data-slot="chat-session-header"]');
      expect(header).not.toBeNull();
      expect(within(header!).getByRole("button", { name: "Rename Plan sprint" })).toBeInTheDocument();
      expect(within(header!).getByRole("button", { name: "Toggle chat inspector" })).toBeInTheDocument();
    });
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
