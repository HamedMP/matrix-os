// @vitest-environment jsdom

import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CanonicalCreateChatTurnRequestSchema, CanonicalProviderCatalogSchema } from "@matrix-os/contracts";
import { ChatApp } from "../../shell/src/components/ChatApp.js";
import { useChatProviderState } from "../../shell/src/components/chat-app-provider-setup.js";
import { OPEN_PROVIDER_SETTINGS_EVENT, PROVIDER_SETTINGS_CHANGED_EVENT } from "../../shell/src/lib/canonical-provider-setup.js";
import { TERMINAL_AGENT_OPTIONS } from "../../shell/src/components/terminal/terminal-agent-options.js";

// This suite isolates catalog/send binding; connection actions are covered by chat-provider-onboarding.test.tsx.
vi.mock("../../shell/src/components/chat-provider-onboarding", () => ({
  ChatProviderOnboarding: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

// The Projects rail loads its own list; these suites count only provider requests.
vi.mock("../../shell/src/components/chat/web-projects", async (original) => ({
  ...await original<typeof import("../../shell/src/components/chat/web-projects")>(),
  useWebProjects: () => ({ identity: "owner", projects: [], loading: false, error: false, retry: () => {} }),
}));
vi.mock("@clerk/nextjs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@clerk/nextjs")>()),
  useOrganization: () => ({ organization: null }),
  useAuth: () => ({userId:null,sessionId:null}),
}));

function providerCatalog(available = true, secondModel = false) {
  return CanonicalProviderCatalogSchema.parse({
    revision: "catalog_shell",
    drivers: [
      { kind: "pi", displayName: "Pi", adapterVersion: "1.0.0", capabilityClass: "coding_agent" },
      { kind: "opencode", displayName: "OpenCode", adapterVersion: "1.0.0", capabilityClass: "coding_agent" },
    ],
    instances: [{
      id: "pi_default", driverKind: "pi", displayName: "Pi",
      availability: available ? "available" : "unavailable",
      ...(available ? {} : { unavailabilityReason: "disabled_in_settings" }),
      workspaceRequirement: "project_optional",
      models: available ? [{
        id: "anthropic:claude-sonnet-5", displayName: "Claude Sonnet 5", availability: "available",
        capabilities: ["reasoning", "tools"], supportsVision: false, supportsToolUse: true,
      }, ...(secondModel ? [{
        id: "anthropic:claude-opus-5", displayName: "Claude Opus 5", availability: "available" as const,
        capabilities: ["reasoning" as const, "tools" as const], supportsVision: false, supportsToolUse: true,
      }] : [])] : [],
      options: available ? [{
        id: "effort", label: "Reasoning", kind: "enum", placement: "composer",
        values: [{ value: "low", label: "Low" }, { value: "high", label: "High" }], defaultValue: "low",
      }, { id: "thinking", label: "Thinking", kind: "boolean", placement: "advanced", defaultValue: false }] : [],
      skills: [], commands: [], setupActions: available ? [] : [{
        id: "pi_settings", kind: "open_settings", label: "Configure Pi",
      }],
      supports: {
        rootChat: true, resume: true, cancellation: true, attachments: ["structured_ref"], tools: [],
        approvals: false, userInput: false, worktrees: "optional", resources: ["project"],
        interactionModes: ["default", "plan"], permissionModes: ["supervised", "full_access"],
      },
      ...(available ? { defaultSelection: { instanceId: "pi_default", model: "anthropic:claude-sonnet-5" } } : {}),
      catalogRevision: "catalog_shell",
    }, {
      id: "opencode_default", driverKind: "opencode", displayName: "OpenCode",
      availability: "unavailable", unavailabilityReason: "runtime_not_runnable",
      workspaceRequirement: "project_optional", models: [], options: [], skills: [], commands: [], setupActions: [{
        id: "opencode_connect", kind: "foreground_terminal", label: "Connect OpenCode", command: "sh -lc 'opencode'",
      }],
      supports: {
        rootChat: true, resume: true, cancellation: true, attachments: [], tools: [], approvals: false,
        userInput: false, worktrees: "optional", resources: [], interactionModes: [], permissionModes: [],
      },
      catalogRevision: "catalog_shell",
    }],
  });
}

function openClawCatalog() {
  const source = providerCatalog();
  const instance = source.instances[0]!;
  return CanonicalProviderCatalogSchema.parse({
    ...source,
    drivers: [{ kind: "openclaw", displayName: "OpenClaw", adapterVersion: "1.0.0", capabilityClass: "system_agent" }],
    instances: [{
      ...instance,
      id: "openclaw_default",
      driverKind: "openclaw",
      displayName: "OpenClaw",
      defaultSelection: { instanceId: "openclaw_default", model: "anthropic:claude-sonnet-5" },
    }],
  });
}

function twoAvailableProviderCatalog() {
  const source = providerCatalog(true, true);
  return CanonicalProviderCatalogSchema.parse({
    ...source,
    instances: source.instances.map((instance) => instance.id === "opencode_default" ? {
      ...source.instances[0],
      id: "opencode_default",
      driverKind: "opencode",
      displayName: "OpenCode",
      models: [{
        id: "openai:gpt-5", displayName: "GPT-5", availability: "available",
        capabilities: ["reasoning", "tools"], supportsVision: false, supportsToolUse: true,
      }],
      defaultSelection: { instanceId: "opencode_default", model: "openai:gpt-5" },
    } : instance),
  });
}

beforeEach(() => {
  window.localStorage.clear();
  vi.restoreAllMocks();
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});

describe("Chat canonical provider state", () => {
  it("reuses the loaded Web Desktop/Canvas catalog when opening and reopening model choices", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json(providerCatalog()));
    vi.stubGlobal("fetch", fetchMock);
    render(<ChatApp messages={[]} busy={false} connected conversations={[]}
      onNewChat={vi.fn()} onSwitchConversation={vi.fn()} onSubmit={vi.fn()} />);
    const trigger = screen.getByRole("button", { name: "Choose model and provider" });
    await waitFor(() => expect(within(trigger).queryByRole("status")).toBeNull());
    const catalogReads = () => fetchMock.mock.calls.filter(([url]) => String(url).includes("/api/chat-providers")).length;
    expect(catalogReads()).toBe(1);
    fireEvent.click(trigger);
    expect(screen.getByRole("dialog")).toBeVisible();
    expect(catalogReads()).toBe(1);
    expect(within(trigger).queryByRole("status")).toBeNull();
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
    fireEvent.click(trigger);
    expect(catalogReads()).toBe(1);
    expect(within(trigger).queryByRole("status")).toBeNull();
    act(() => window.dispatchEvent(new CustomEvent(PROVIDER_SETTINGS_CHANGED_EVENT)));
    await waitFor(() => expect(catalogReads()).toBe(2));
  });

  it("copies the canonical chat ID from Web Desktop and Web Canvas conversation content", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(providerCatalog())));
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(<ChatApp messages={[{ id: "msg_copy", role: "user", content: "Inspect this run", timestamp: 1000 }]}
      sessionId="chat_web_content" busy={false} connected onSubmit={vi.fn()} conversations={[]}
      onNewChat={vi.fn()} onSwitchConversation={vi.fn()} />);
    fireEvent.contextMenu(screen.getByText("Inspect this run"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Copy chat ID" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("chat_web_content"));
    vi.unstubAllGlobals();
  });

  it("renders attachment-only user messages without an empty text bubble", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(providerCatalog())));
    const { container } = render(<ChatApp
      messages={[{ id: "attachment-only", role: "user", content: " \n ", timestamp: 1000,
        attachments: [{ id: "file", kind: "file", label: "notes.txt", path: "temporary/notes.txt" }] }]}
      sessionId="chat_shared" busy={false} connected onSubmit={vi.fn()} conversations={[]}
      onNewChat={vi.fn()} onSwitchConversation={vi.fn()}
    />);
    expect(await screen.findByRole("button", { name: "Preview notes.txt" })).toBeTruthy();
    expect(container.querySelector(".is-user")?.children).toHaveLength(1);
  });

  it("opens a standalone file preview on Web Mobile", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(providerCatalog())));
    render(<ChatApp mobile messages={[{ id: "mobile-file", role: "user", content: "", timestamp: 1000,
      attachments: [{ id: "mobile-attachment", kind: "file", label: "notes.txt", path: "temporary/notes.txt" }] }]}
      sessionId="chat_mobile_file" busy={false} connected onSubmit={vi.fn()} conversations={[]}
      onNewChat={vi.fn()} onSwitchConversation={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview notes.txt" }));
    expect(screen.getByRole("complementary", { name: "Chat file preview" })).toBeTruthy();
  });
  it("closes a desktop file preview through its visible host control", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => url.includes("/api/files/list")
      ? Response.json({ entries: [] }) : Response.json(providerCatalog())));
    render(<ChatApp messages={[{ id: "desktop-file", role: "user", content: "", timestamp: 1000,
      attachments: [{ id: "desktop-attachment", kind: "file", label: "notes.txt", path: "temporary/notes.txt" }] }]}
      sessionId="chat_desktop_file" busy={false} connected onSubmit={vi.fn()} conversations={[]}
      onNewChat={vi.fn()} onSwitchConversation={vi.fn()}
      sideChatClient={{ getSideChat: vi.fn(), createSideChat: vi.fn(), askSideChat: vi.fn() }} />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview notes.txt" }));
    expect(await screen.findByRole("button", { name: /^(?:Close preview|Toggle chat inspector)$/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^(?:Close preview|Toggle chat inspector)$/ }));
    expect(screen.queryByRole("complementary", { name: "Chat file preview" })).toBeNull();
  });
  it("keeps an arriving answer unread until its transcript replaces the archive page", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(providerCatalog())));
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const onRead = vi.fn(async () => true);
    const props = {
      messages: [{ id: "question", role: "user" as const, content: "Inspect this answer", timestamp: 1000 }],
      sessionId: "chat_unseen", busy: false, connected: true,
      conversations: [{ id: "chat_unseen", title: "Selected chat", preview: "", messageCount: 1, updatedAt: 1000 }],
      onNewChat: vi.fn(), onSwitchConversation: vi.fn(), onSubmit: vi.fn(), onUpdateReadState: onRead,
      archiveClient: { list: vi.fn(async () => ({ items: [] })), search: vi.fn(async () => ({ items: [] })),
        updateLifecycle: vi.fn(), delete: vi.fn() },
    };
    const seen = { unread: false, markedUnread: false, version: 1, readThroughSeq: 1, latestIncomingSeq: 1 };
    const view = render(<ChatApp {...props} readState={seen} displayedThroughSeq={1} />);
    fireEvent.click(screen.getByRole("button", { name: "Search chats" }));
    fireEvent.click(screen.getByRole("tab", { name: "Archived", exact: true }));
    fireEvent.click(screen.getByRole("button", { name: "Open archived list" }));
    expect(await screen.findByRole("region", { name: "Archived chats" })).toBeVisible();
    expect(screen.getByText("Inspect this answer")).not.toBeVisible();
    const unseen = { ...seen, unread: true, version: 2, latestIncomingSeq: 2 };
    view.rerender(<ChatApp {...props} messages={[...props.messages,
      { id: "answer", role: "assistant", content: "An unseen answer", timestamp: 2000 }]}
      readState={unseen} displayedThroughSeq={2} />);
    expect(screen.getByText("An unseen answer")).not.toBeVisible();
    act(() => window.dispatchEvent(new Event("focus")));
    expect(onRead).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Selected chat", exact: true }));
    expect(await screen.findByText("An unseen answer")).toBeVisible();
    await waitFor(() => expect(onRead).toHaveBeenCalledWith("chat_unseen", {
      type: "mark_read", throughSeq: 2, baseVersion: 2,
    }));
  });
  it("keeps archive Undo available if restoring the chat rejects", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(providerCatalog())));
    const restore = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(true);
    render(<ChatApp messages={[]} busy={false} connected
      conversations={[{ id: "chat_undo", title: "Chat to archive", preview: "", messageCount: 0, updatedAt: Date.now() }]}
      onNewChat={vi.fn()} onSwitchConversation={vi.fn()} onSubmit={vi.fn()}
      onArchiveConversation={vi.fn(async () => ({ chatId: "chat_undo", revision: 2 }))}
      onRestoreConversation={restore} />);
    fireEvent.contextMenu(screen.getByRole("button", { name: "Chat to archive" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Archive" }));
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(restore).toHaveBeenCalledOnce());
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
    expect(await screen.findByText("Chats could not be restored. Try again.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(restore).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Undo" })).toBeNull());
  });
  it("does not show an old restore error on a newer archive", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(providerCatalog())));
    let rejectFirstRestore: (error: Error) => void = () => {};
    const restore = vi.fn().mockImplementationOnce(() => new Promise<boolean>((_resolve, reject) => {
      rejectFirstRestore = reject;
    })).mockResolvedValue(true);
    render(<ChatApp messages={[]} busy={false} connected
      conversations={[
        { id: "chat_first", title: "First chat", preview: "", messageCount: 0, updatedAt: Date.now() },
        { id: "chat_second", title: "Second chat", preview: "", messageCount: 0, updatedAt: Date.now() },
      ]}
      onNewChat={vi.fn()} onSwitchConversation={vi.fn()} onSubmit={vi.fn()}
      onArchiveConversation={vi.fn(async (chatId: string) => ({ chatId, revision: 2 }))}
      onRestoreConversation={restore} />);
    fireEvent.contextMenu(screen.getByRole("button", { name: "First chat" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Archive" }));
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(restore).toHaveBeenCalledOnce());
    fireEvent.contextMenu(screen.getByRole("button", { name: "Second chat" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Archive" }));
    expect(await screen.findByText("Archived Second chat")).toBeTruthy();
    await act(async () => rejectFirstRestore(new Error("offline")));
    expect(screen.getByText("Archived Second chat")).toBeTruthy();
    expect(screen.queryByText("Chats could not be restored. Try again.")).toBeNull();
  });
  it("opens Agents & providers directly from Settings even while the model catalog is pending", () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    const openSettings = vi.fn();
    window.addEventListener(OPEN_PROVIDER_SETTINGS_EVENT, openSettings);
    try {
      render(<ChatApp messages={[]} busy={false} connected conversations={[]}
        onNewChat={vi.fn()} onSwitchConversation={vi.fn()} onSubmit={vi.fn()} />);
      fireEvent.click(screen.getByRole("button", { name: "Open Agents & providers settings" }));
      expect(openSettings).toHaveBeenCalledOnce();
      expect(screen.queryByRole("dialog", { name: "Choose model and provider" })).toBeNull();
    } finally {
      window.removeEventListener(OPEN_PROVIDER_SETTINGS_EVENT, openSettings);
    }
  });

  it("opens model choices from the composer toolbar and dismisses with Escape and the trigger", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(providerCatalog())));
    render(<ChatApp messages={[]} busy={false} connected conversations={[]}
      onNewChat={vi.fn()} onSwitchConversation={vi.fn()} onSubmit={vi.fn()} />);
    const trigger = await screen.findByRole("button", { name: "Choose model and provider" });
    await waitFor(() => expect(trigger).toHaveTextContent("Claude Sonnet 5"));
    expect(trigger.closest('[data-slot="prompt-input-toolbar"]')).not.toBeNull();
    fireEvent.click(trigger);
    expect(screen.getByRole("dialog")).toHaveAttribute("data-slot", "provider-model-picker");
    expect(screen.queryByRole("button", { name: "Connect OpenCode" })).toBeNull();
    expect(screen.queryByText("Execution options")).toBeNull();
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    // Radix restores focus to the trigger right after the popover unmounts.
    await waitFor(() => expect(trigger).toHaveFocus());
    fireEvent.click(trigger);
    fireEvent.click(trigger);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("renames the shared Web Desktop and Web Canvas Chat from the header, rail double-click, and context menu", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(providerCatalog())));
    const onSwitchConversation = vi.fn();
    const renameConversation = vi.fn(async () => true);
    const conversation = {
      id: "chat_shared", title: "Old title", preview: "Last message", messageCount: 1, updatedAt: Date.now(),
    };

    const { rerender } = render(<ChatApp
      messages={[]} sessionId="chat_shared" busy={false} connected conversations={[conversation]}
      activeConversationTitle="Old title" onRenameConversation={renameConversation}
      onNewChat={vi.fn()} onSwitchConversation={onSwitchConversation} onSubmit={vi.fn()}
    />);

    fireEvent.click(await screen.findByRole("button", { name: "Rename Old title" }));
    const headerEditor = await screen.findByRole("textbox", { name: "Rename Old title" });
    fireEvent.click(headerEditor);
    expect(screen.getByRole("textbox", { name: "Rename Old title" })).toBeVisible();
    fireEvent.change(headerEditor, { target: { value: "Header title" } });
    fireEvent.keyDown(headerEditor, { key: "Enter" });
    await waitFor(() => expect(renameConversation).toHaveBeenCalledWith("chat_shared", "Header title", expect.any(Function)));

    renameConversation.mockClear();
    rerender(<ChatApp
      messages={[]} sessionId="chat_shared" busy={false} connected
      conversations={[{ ...conversation, title: "Header title" }]}
      activeConversationTitle="Header title" onRenameConversation={renameConversation}
      onNewChat={vi.fn()} onSwitchConversation={onSwitchConversation} onSubmit={vi.fn()}
    />);
    const row = screen.getByRole("button", { name: "Header title" });
    fireEvent.click(row, { detail: 1 });
    fireEvent.click(row, { detail: 2 });
    fireEvent.doubleClick(row, { detail: 2 });
    expect(await screen.findByRole("textbox", { name: "Rename Header title" })).toBeVisible();
    expect(onSwitchConversation).not.toHaveBeenCalled();

    fireEvent.keyDown(screen.getByRole("textbox", { name: "Rename Header title" }), { key: "Escape" });
    fireEvent.contextMenu(screen.getByRole("button", { name: "Header title" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
    expect(await screen.findByRole("textbox", { name: "Rename Header title" })).toBeVisible();
  });

  it("keeps the shared Web Mobile Chat header rename touch-accessible", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(providerCatalog())));
    const renameConversation = vi.fn(async () => true);
    render(<ChatApp
      mobile messages={[]} sessionId="chat_mobile" busy={false} connected
      conversations={[{ id: "chat_mobile", title: "Mobile title", preview: "", messageCount: 0, updatedAt: Date.now() }]}
      activeConversationTitle="Mobile title" onRenameConversation={renameConversation}
      onNewChat={vi.fn()} onSwitchConversation={vi.fn()} onSubmit={vi.fn()}
    />);

    const titleButton = await screen.findByRole("button", { name: "Rename Mobile title" });
    expect(titleButton.className).toContain("min-h-11");
    fireEvent.click(titleButton);
    const editor = await screen.findByRole("textbox", { name: "Rename Mobile title" });
    fireEvent.change(editor, { target: { value: "Renamed on mobile" } });
    fireEvent.keyDown(editor, { key: "Enter" });

    await waitFor(() => expect(renameConversation).toHaveBeenCalledWith("chat_mobile", "Renamed on mobile", expect.any(Function)));
  });

  it("does not let an earlier pending rename close a later editor", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(providerCatalog())));
    let resolveRename!: (value: boolean) => void;
    const renameConversation = vi.fn(() => new Promise<boolean>((resolve) => { resolveRename = resolve; }));
    render(<ChatApp
      messages={[]} sessionId="chat_a" busy={false} connected
      conversations={[
        { id: "chat_a", title: "Alpha", preview: "", messageCount: 0, updatedAt: Date.now() },
        { id: "chat_b", title: "Beta", preview: "", messageCount: 0, updatedAt: Date.now() - 1 },
      ]}
      activeConversationTitle="Alpha" onRenameConversation={renameConversation}
      onNewChat={vi.fn()} onSwitchConversation={vi.fn()} onSubmit={vi.fn()}
    />);
    fireEvent.click(await screen.findByRole("button", { name: "Rename Alpha" }));
    const editor = await screen.findByRole("textbox", { name: "Rename Alpha" });
    fireEvent.change(editor, { target: { value: "Alpha pending" } });
    fireEvent.keyDown(editor, { key: "Enter" });
    await waitFor(() => expect(renameConversation).toHaveBeenCalledOnce());

    expect(screen.getByRole("button", { name: "Beta" })).toHaveProperty("ondblclick", null);
    expect(screen.getByRole("textbox", { name: "Rename Alpha" })).toBeDisabled();
    await act(async () => resolveRename(true));
  });

  it("coalesces a focus refresh that arrives while the provider catalog is in flight", async () => {
    let resolveFirst: ((response: Response) => void) | undefined;
    const first = new Promise<Response>((resolve) => { resolveFirst = resolve; });
    const fetchMock = vi.fn<typeof fetch>()
      .mockImplementationOnce(() => first)
      .mockImplementation(async () => Response.json(providerCatalog()));
    vi.stubGlobal("fetch", fetchMock);
    render(<ChatApp
      messages={[]} sessionId={undefined} busy={false} connected conversations={[]}
      onNewChat={vi.fn<typeof fetch>()} onSwitchConversation={vi.fn<typeof fetch>()} onSubmit={vi.fn<typeof fetch>()}
    />);

    fireEvent(window, new Event("focus"));
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes("/api/chat-providers"))).toHaveLength(1);
    resolveFirst!(Response.json(providerCatalog()));

    // The composer toolbar names the harness once the catalog has loaded.
    await waitFor(() => expect(screen.getByRole("button", { name: "Choose model and provider" })).toHaveTextContent("Pi"));
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes("/api/chat-providers"))).toHaveLength(1);
  });

  it("retains trust after a routine failure and forces the next read while settings trust is suspended", async () => {
    const initial = Promise.withResolvers<Response>();
    const routine = Promise.withResolvers<Response>();
    const settings = Promise.withResolvers<Response>();
    const recovery = Promise.withResolvers<Response>();
    const fetchCatalog = vi.fn<typeof fetch>(async () => { throw new Error("Unexpected provider catalog read"); })
      .mockImplementationOnce(() => initial.promise)
      .mockImplementationOnce(() => routine.promise)
      .mockImplementationOnce(() => settings.promise)
      .mockImplementationOnce(() => recovery.promise);
    vi.stubGlobal("fetch", ((input, init) => {
      const path = new URL(String(input), window.location.href).pathname;
      // The shared WebSocket's credential retry can overlap this hook test.
      if (!path.endsWith("/api/chat-providers")) return Promise.resolve(new Response(null, { status: 503 }));
      return fetchCatalog(input, init);
    }) satisfies typeof fetch);
    const { result } = renderHook(() => useChatProviderState());
    expect(fetchCatalog).toHaveBeenCalledTimes(1);
    await act(async () => initial.resolve(Response.json(providerCatalog())));
    expect(result.current.hasTrustedCatalog).toBe(true);

    act(() => window.dispatchEvent(new Event("focus")));
    expect(fetchCatalog).toHaveBeenCalledTimes(2);
    expect(String(fetchCatalog.mock.calls[1]?.[0])).not.toContain("refresh=true");
    await act(async () => routine.resolve(new Response(null, { status: 503 })));
    expect(result.current.unavailable).toBe(true);
    expect(result.current.hasTrustedCatalog).toBe(true);

    act(() => window.dispatchEvent(new CustomEvent(PROVIDER_SETTINGS_CHANGED_EVENT)));
    expect(fetchCatalog).toHaveBeenCalledTimes(3);
    expect(String(fetchCatalog.mock.calls[2]?.[0])).toContain("refresh=true");
    expect(result.current.hasTrustedCatalog).toBe(false);
    await act(async () => settings.resolve(new Response(null, { status: 503 })));
    expect(result.current.hasTrustedCatalog).toBe(false);

    act(() => window.dispatchEvent(new Event("focus")));
    expect(fetchCatalog).toHaveBeenCalledTimes(4);
    expect(String(fetchCatalog.mock.calls[3]?.[0])).toContain("refresh=true");
    expect(result.current.hasTrustedCatalog).toBe(false);
    await act(async () => recovery.resolve(Response.json(providerCatalog())));
    expect(result.current.hasTrustedCatalog).toBe(true);
    expect(result.current.unavailable).toBe(false);
    expect(fetchCatalog).toHaveBeenCalledTimes(4);
  });

  it("refreshes the canonical catalog after provider settings change", async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL) => Response.json(providerCatalog()));
    vi.stubGlobal("fetch", fetchMock);
    render(<ChatApp
      messages={[]} sessionId={undefined} busy={false} connected conversations={[]}
      onNewChat={vi.fn()} onSwitchConversation={vi.fn()} onSubmit={vi.fn()}
    />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(String(fetchMock.mock.calls[0]?.[0])).toMatch(/\/api\/chat-providers\?includeConnectionLabels=true&includeConnectionState=true&includeFundingState=true&includeChatFunding=true&includeObservationState=true&includeAntigravity=true$/);

    fireEvent(window, new Event(PROVIDER_SETTINGS_CHANGED_EVENT));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain("/api/chat-providers?refresh=true&includeConnectionLabels=true&includeConnectionState=true&includeFundingState=true&includeChatFunding=true&includeObservationState=true&includeAntigravity=true");
  });

  it("uses the canonical catalog, preserves the draft, and submits the exact harness route", async () => {
    const fetchMock = vi.fn(async () => Response.json(providerCatalog()));
    vi.stubGlobal("fetch", fetchMock);
    const onSubmit = vi.fn(async () => false);
    render(<ChatApp
      messages={[]} sessionId={undefined} busy={false} connected conversations={[]}
      onNewChat={vi.fn()} onSwitchConversation={vi.fn()} onSubmit={onSubmit}
    />);

    // The composer toolbar names the harness once the catalog has loaded.
    await waitFor(() => expect(screen.getByRole("button", { name: "Choose model and provider" })).toHaveTextContent("Pi"));
    const draft = screen.getByPlaceholderText("How can I help you today?");
    fireEvent.change(draft, { target: { value: "Keep this draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Choose model and provider" }));

    expect(await screen.findByRole("option", { name: "Claude Sonnet 5 via Pi" })).toBeVisible();
    expect(screen.getByRole("option", { name: "Claude Sonnet 5 via Pi" }).querySelector("img"))
      .toHaveAttribute("src", TERMINAL_AGENT_OPTIONS.find((agent) => agent.id === "pi")!.logoSrc);
    fireEvent.click(screen.getByRole("button", { name: "OpenCode agent, Not supported in this runtime" }));
    expect(screen.getByText("Not supported in this runtime")).toBeVisible();
    expect(screen.queryByText("Channels")).toBeNull();
    expect(draft).toHaveValue("Keep this draft");
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/api\/chat-providers\?includeConnectionLabels=true&includeConnectionState=true&includeFundingState=true&includeChatFunding=true&includeObservationState=true&includeAntigravity=true$/), expect.any(Object));

    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Permission mode" }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Full Access" }));
    fireEvent.click(screen.getByRole("button", { name: "Reasoning" }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "High" }));
    // Like Electron Desktop, the toolbar offers composer options only; advanced ones keep their saved value.
    expect(screen.queryByRole("button", { name: "Thinking" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Interaction mode" })).toBeNull();

    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(
      "Keep this draft", undefined, {
        displayText: "Keep this draft",
        clientRequestId: expect.any(String),
        onAccepted: expect.any(Function),
        onShown: expect.any(Function),
        onAdmissionUnconfirmed: expect.any(Function),
        instanceId: "pi_default",
        model: "anthropic:claude-sonnet-5",
        interactionMode: "default",
        permissionMode: "full_access",
        modelOptions: [{ id: "effort", value: "high" }, { id: "thinking", value: false }],
      },
    ));
    const options = onSubmit.mock.calls[0]![2]!;
    expect(CanonicalCreateChatTurnRequestSchema.shape.clientRequestId.safeParse(options.clientRequestId).success).toBe(true);
    expect(draft).toHaveValue("Keep this draft");
    act(() => { options.onAccepted?.(); });
    expect(draft).toHaveValue("");
  });

  it("keeps offline drafts editable while disabling submission for settings-disabled harnesses", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(providerCatalog(false))));
    const onSubmit = vi.fn();
    render(<ChatApp
      messages={[]} sessionId={undefined} busy={false} connected conversations={[]}
      onNewChat={vi.fn()} onSwitchConversation={vi.fn()} onSubmit={onSubmit}
    />);

    expect(await screen.findByPlaceholderText("Write or dictate a draft — connect a harness to send")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Choose model and provider" }));
    fireEvent.click(await screen.findByRole("button", { name: "Pi agent, Disabled in Settings" }));
    expect(await screen.findByText("Disabled in Settings")).toBeVisible();
    const draft = screen.getByPlaceholderText("Write or dictate a draft — connect a harness to send");
    expect(draft).toBeEnabled();
    fireEvent.change(draft, { target: { value: "Keep this offline draft" } });
    expect(draft).toHaveValue("Keep this offline draft");
    const send = screen.getByRole("button", { name: "Send" });
    expect(send).toBeDisabled();
    fireEvent.click(send);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("asks for a Project before sending to a harness that runs only inside one, on every Web surface", async () => {
    const projectOnly = () => {
      const source = providerCatalog();
      return CanonicalProviderCatalogSchema.parse({ ...source, instances: source.instances.map(instance =>
        instance.id === "pi_default" ? { ...instance, workspaceRequirement: "project_required" } : instance) });
    };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(projectOnly())));
    const onSubmit = vi.fn(async () => true);
    const props = { messages: [], sessionId: undefined, busy: false, connected: true, conversations: [],
      onNewChat: vi.fn(), onSwitchConversation: vi.fn(), onSubmit };
    const view = render(<ChatApp {...props} />);

    const draft = await screen.findByPlaceholderText("Choose a Project before sending this message.");
    expect(draft).toBeEnabled();
    await waitFor(() => expect(screen.getByRole("button", { name: "Choose model and provider" })).toHaveTextContent("Project required"));
    fireEvent.change(draft, { target: { value: "Explain this repo" } });
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(onSubmit).not.toHaveBeenCalled();

    view.rerender(<ChatApp {...props} chatProjectId="proj_matrix" />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Choose model and provider" })).not.toHaveTextContent("Project required"));
    expect(screen.queryByPlaceholderText("Choose a Project before sending this message.")).toBeNull();
  });

  it("renders canonical setup actions for shared Canvas and web desktop Chat", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(providerCatalog(false))));
    const onProviderSetupAction = vi.fn();
    render(<ChatApp
      messages={[]} sessionId={undefined} busy={false} connected conversations={[]}
      onNewChat={vi.fn()} onSwitchConversation={vi.fn()} onSubmit={vi.fn()}
      onProviderSetupAction={onProviderSetupAction}
    />);

    fireEvent.click(screen.getByRole("button", { name: "Choose model and provider" }));
    fireEvent.click(await screen.findByRole("button", { name: "Pi agent, Disabled in Settings" }));
    fireEvent.click(await screen.findByRole("button", { name: "Configure Pi" }));
    // A setup action closes the picker, as on Electron Desktop.
    fireEvent.click(screen.getByRole("button", { name: "Choose model and provider" }));
    fireEvent.click(await screen.findByRole("button", { name: "OpenCode agent, Not supported in this runtime" }));
    fireEvent.click(screen.getByRole("button", { name: "Connect OpenCode" }));

    expect(onProviderSetupAction).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ id: "pi_default" }),
      expect.objectContaining({ kind: "open_settings", id: "pi_settings" }),
    );
    expect(onProviderSetupAction).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ id: "opencode_default" }),
      expect.objectContaining({ kind: "foreground_terminal", id: "opencode_connect" }),
    );
  });

  it("keeps the draft editable but fails submission closed when a bound harness route is unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(providerCatalog())));
    const onSubmit = vi.fn();
    render(<ChatApp
      messages={[]} sessionId="chat_bound" busy={false} connected conversations={[]}
      providerSelection={{ instanceId: "opencode_default", model: "openai:gpt-5" }}
      boundProviderInstanceId="opencode_default"
      onNewChat={vi.fn()} onSwitchConversation={vi.fn()} onSubmit={onSubmit}
    />);

    expect(await screen.findByPlaceholderText("Write or dictate a draft — connect a harness to send")).toBeVisible();
    const draft = screen.getByPlaceholderText("Write or dictate a draft — connect a harness to send");
    expect(draft).toBeEnabled();
    fireEvent.change(draft, { target: { value: "Keep this bound draft" } });
    expect(draft).toHaveValue("Keep this bound draft");
    const send = screen.getByRole("button", { name: "Send" });
    expect(send).toBeDisabled();
    fireEvent.click(send);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("locks an existing chat to its instance while allowing its model and run controls to change", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(providerCatalog(true, true))));
    const onSubmit = vi.fn();
    render(<ChatApp
      messages={[]} sessionId="chat_bound" busy={false} connected conversations={[]}
      providerSelection={{
        instanceId: "pi_default", model: "anthropic:claude-sonnet-5",
        options: [{ id: "effort", value: "high" }],
      }}
      boundProviderInstanceId="pi_default"
      onNewChat={vi.fn()} onSwitchConversation={vi.fn()} onSubmit={onSubmit}
    />);

    fireEvent.change(await screen.findByPlaceholderText("How can I help you today?"), { target: { value: "Continue" } });
    fireEvent.click(screen.getByRole("button", { name: "Choose model and provider" }));
    const opus = await screen.findByRole("option", { name: "Claude Opus 5 via Pi" });
    await waitFor(() => expect(opus).toBeEnabled());
    fireEvent.click(opus);
    fireEvent.click(screen.getByRole("button", { name: "Permission mode" }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Full Access" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith("Continue", undefined, expect.objectContaining({
      instanceId: "pi_default",
      model: "anthropic:claude-opus-5",
      interactionMode: "default",
      permissionMode: "full_access",
      modelOptions: [{ id: "effort", value: "high" }, { id: "thinking", value: false }],
    })));
  });

  it("keeps Provider selection available until the first root Turn binds the Chat", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(twoAvailableProviderCatalog())));
    const onSubmit = vi.fn();
    render(<ChatApp
      messages={[]} sessionId="chat_unbound" busy={false} connected conversations={[]}
      providerSelection={{ instanceId: "pi_default", model: "anthropic:claude-sonnet-5" }}
      onNewChat={vi.fn()} onSwitchConversation={vi.fn()} onSubmit={onSubmit}
    />);

    fireEvent.change(await screen.findByPlaceholderText("How can I help you today?"), { target: { value: "Use OpenCode" } });
    fireEvent.click(screen.getByRole("button", { name: "Choose model and provider" }));
    fireEvent.click(await screen.findByRole("button", { name: "OpenCode agent, Available" }));
    const openCode = await screen.findByRole("option", { name: "GPT-5 via OpenCode" });
    expect(openCode).toBeEnabled();
    fireEvent.click(openCode);
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith("Use OpenCode", undefined, expect.objectContaining({
      instanceId: "opencode_default",
      model: "openai:gpt-5",
    })));
  });

  it("renders and submits canonical approval actions", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(providerCatalog())));
    const onSubmitApproval = vi.fn(async () => true);
    render(<ChatApp
      messages={[{
        id: "msg_approval", role: "system", content: "Run command: Allow this command?", timestamp: Date.now(),
        metadata: { canonicalApproval: {
          runId: "run_original", approvalId: "approval_1", title: "Run command", description: "Allow this command?",
          risk: "medium", allowedDecisions: ["approve", "decline"], pending: true,
        } },
      }]}
      sessionId="chat_approval" busy connected conversations={[]}
      onNewChat={vi.fn()} onSwitchConversation={vi.fn()} onSubmit={vi.fn()}
      onSubmitApproval={onSubmitApproval}
    />);

    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    await waitFor(() => expect(onSubmitApproval).toHaveBeenCalledWith("run_original", "approval_1", "approve", undefined));
    expect(screen.getByRole("button", { name: "Decline" })).toBeVisible();
  });

  it("shows one safe shell notification when a canonical setup action fails", async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).includes("/api/chat-providers")) return Response.json(providerCatalog(false));
      if (String(url).includes("/api/terminal/sessions") && init?.method === "POST") {
        return Response.json({ error: "private terminal failure" }, { status: 503 });
      }
      throw new Error("Unexpected request");
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<ChatApp
      messages={[]} sessionId={undefined} busy={false} connected conversations={[]}
      onNewChat={vi.fn()} onSwitchConversation={vi.fn()} onSubmit={vi.fn()}
    />);

    fireEvent.click(screen.getByRole("button", { name: "Choose model and provider" }));
    fireEvent.click(await screen.findByRole("button", { name: "OpenCode agent, Not supported in this runtime" }));
    fireEvent.click(await screen.findByRole("button", { name: "Connect OpenCode" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Could not open setup. Open Settings to continue.");
    expect(screen.queryByText("private terminal failure")).toBeNull();
  });

  it("keeps Hermes channel controls and prompt instructions out of OpenClaw turns", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(openClawCatalog())));
    const onSubmit = vi.fn();
    render(<ChatApp
      messages={[]} sessionId={undefined} busy={false} connected conversations={[]}
      onNewChat={vi.fn()} onSwitchConversation={vi.fn()} onSubmit={onSubmit}
    />);

    fireEvent.change(await screen.findByPlaceholderText("How can I help you today?"), { target: { value: "Hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Choose model and provider" }));
    expect(screen.queryByText("Channels")).toBeNull();
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith("Hello", undefined, expect.not.objectContaining({
      promptText: expect.anything(),
    })));
  });
});

it("retains a saved native Codex choice during checking rather than choosing another provider", async () => {
  const base = providerCatalog().instances[0]!;
  const selection = { instanceId: "codex_default", modelId: "gpt-5.6-sol" };
  window.localStorage.setItem("matrix:canonical-chat-provider-selection", JSON.stringify({ key: `${selection.instanceId}:${selection.modelId}`, options: [], interactionMode: "default", permissionMode: "supervised" }));
  const catalog = { revision: "catalog_shell", drivers: [{ kind: "codex", displayName: "Codex", adapterVersion: "1.0.0", capabilityClass: "coding_agent" }, { kind: "pi", displayName: "Pi", adapterVersion: "1.0.0", capabilityClass: "coding_agent" }], instances: [
    { ...base, id: selection.instanceId, driverKind: "codex", displayName: "Codex", availability: "unavailable", observationState: "checking", unavailabilityReason: "runtime_unavailable", models: [{ ...base.models[0], id: selection.modelId, displayName: "GPT-5.6-Sol", availability: "unavailable" }], defaultSelection: undefined }, base,
  ] };
  CanonicalProviderCatalogSchema.parse(catalog);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(catalog), { status: 200 })));
  const { result } = renderHook(() => useChatProviderState());
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.displaySelection).toEqual(selection);
  expect(result.current.selected).toBeNull();
  expect(result.current.selectionStatus).toBe("Checking Codex access…");
});

it("remembers the last explicit Matrix AI model for new Web chats while isolating bound chat controls", async () => {
  const source = providerCatalog();
  const base = source.instances[0]!;
  const instanceId = "matrix_pi_default";
  const deepSeek = "@cf/deepseek-ai/deepseek-v4.1-flash-1017";
  const glm = "@cf/zai-org/glm-5.3";
  const catalog = CanonicalProviderCatalogSchema.parse({
    revision: source.revision,
    drivers: [{ kind: "matrix_pi", displayName: "Pi", adapterVersion: "1.0.0", capabilityClass: "system_agent" }],
    instances: [{
      ...base, id: instanceId, driverKind: "matrix_pi", displayName: "Matrix AI", connectionLabel: "Matrix AI",
      connectionState: "ready", defaultSelection: { instanceId, model: deepSeek },
      models: [
        { ...base.models[0]!, id: deepSeek, displayName: "DeepSeek V4.1 Flash" },
        { ...base.models[0]!, id: glm, displayName: "GLM 5.3" },
      ],
    }],
  });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(catalog)));
  const props = { messages: [], busy: false, connected: true, conversations: [], onNewChat: vi.fn(), onSwitchConversation: vi.fn(), onSubmit: vi.fn() };
  const picker = () => screen.getByRole("button", { name: "Choose model and provider" });
  const permission = () => screen.getByRole("button", { name: "Permission mode" });
  const reasoning = () => screen.getByRole("button", { name: "Reasoning" });
  const view = render(<ChatApp {...props} sessionId="chat_glm" providerSelection={{ instanceId, model: glm }} boundProviderInstanceId={instanceId} />);
  await waitFor(() => expect(picker()).toHaveAttribute("data-model", glm));
  view.rerender(<ChatApp {...props} />);
  expect(picker()).toHaveAttribute("data-model", deepSeek);

  view.rerender(<ChatApp {...props} sessionId="chat_deepseek" providerSelection={{ instanceId, model: deepSeek }} boundProviderInstanceId={instanceId} />);
  fireEvent.click(permission());
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "Full Access" }));
  fireEvent.click(reasoning());
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "High" }));
  fireEvent.click(picker());
  fireEvent.click(await screen.findByRole("option", { name: "GLM 5.3 via Matrix AI" }));
  expect(picker()).toHaveAttribute("data-model", glm);
  expect(permission()).toHaveTextContent("Full Access");
  expect(reasoning()).toHaveTextContent("High");

  view.rerender(<ChatApp {...props} />);
  expect(picker()).toHaveAttribute("data-model", glm);
  expect(permission()).toHaveTextContent("Supervised");
  expect(reasoning()).toHaveTextContent("Low");
  view.unmount();
  render(<ChatApp {...props} />);
  await waitFor(() => expect(picker()).toHaveAttribute("data-model", glm));
});

it.each([false, true])("keeps explicitly chosen unavailable Matrix models selectable and saved without enabling Web send (mobile=%s)", async mobile => {
  const catalog = providerCatalog(true, true);
  const base = catalog.instances[0]!;
  catalog.drivers.push({ kind: "matrix_pi", displayName: "Pi", adapterVersion: "1.0.0", capabilityClass: "system_agent" });
  catalog.instances.push({ ...base, id: "matrix_pi_default", driverKind: "matrix_pi", displayName: "Matrix AI", connectionLabel: "Matrix AI",
    availability: "unavailable", connectionState: "unavailable", unavailabilityReason: "runtime_unavailable", options: [], defaultSelection: undefined,
    models: base.models.map(model => ({ ...model, availability: "unavailable" as const })) });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(catalog)));
  const onSubmit = vi.fn();
  const props = { messages: [], busy: false, connected: true, conversations: [], mobile, onNewChat: vi.fn(), onSwitchConversation: vi.fn(), onSubmit };
  const view = render(<ChatApp {...props} />);
  const trigger = await screen.findByRole("button", { name: "Choose model and provider" });
  await waitFor(() => expect(trigger).toHaveAttribute("aria-busy", "false"));
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("button", { name: "Matrix AI agent, Matrix AI unavailable" }));
  const model = screen.getByRole("option", { name: "Claude Opus 5 via Matrix AI" });
  expect(model).toBeEnabled();
  fireEvent.click(model);
  expect(trigger).toHaveAttribute("data-provider-instance", "matrix_pi_default");
  expect(trigger).toHaveAttribute("data-model", "anthropic:claude-opus-5");
  expect(trigger.title).toContain("Unavailable");
  fireEvent.change(screen.getByRole("textbox", { name: "Message chat" }), { target: { value: "Keep my intended model" } });
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  expect(onSubmit).not.toHaveBeenCalled();
  const managed = catalog.instances.find(instance => instance.id === "matrix_pi_default")!;
  managed.connectionState = "credit_reserved";
  act(() => window.dispatchEvent(new CustomEvent(PROVIDER_SETTINGS_CHANGED_EVENT)));
  await waitFor(() => expect(trigger.title).toContain("Credit reserved"));
  expect(trigger).toHaveAttribute("data-provider-instance", "matrix_pi_default");
  expect(trigger).toHaveAttribute("data-model", "anthropic:claude-opus-5");
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  managed.availability = "available";
  managed.connectionState = "ready";
  delete managed.unavailabilityReason;
  managed.models.forEach(model => { model.availability = "available"; });
  managed.defaultSelection = { instanceId: managed.id, model: managed.models[0]!.id };
  act(() => window.dispatchEvent(new CustomEvent(PROVIDER_SETTINGS_CHANGED_EVENT)));
  await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
  expect(trigger).toHaveAttribute("data-model", "anthropic:claude-opus-5");
  expect(trigger.title).not.toContain("Unavailable");
  view.unmount();
  render(<ChatApp {...props} />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Choose model and provider" })).toHaveAttribute("data-model", "anthropic:claude-opus-5"));
  expect(screen.getByRole("button", { name: "Choose model and provider" })).toHaveAttribute("data-provider-instance", "matrix_pi_default");
});
