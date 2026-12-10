// @vitest-environment jsdom
// Outcome (Figma 3b.12) in the Web Studio Chat tab, at parity with Electron Desktop: Esc in the composer stops the active
// run, an open model picker closes on Esc before any run is stopped, ⌘⇧M (Ctrl+Alt+Shift+M off macOS, as in jsdom) opens
// the model picker, and the shortcut sheet lists them. The classic Chat window and a Chat tab that is not active bind
// and list nothing. Faults: the keys missing on Web, a run stopped behind an open menu, keys leaking out of Studio.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CanonicalProviderCatalogSchema } from "@matrix-os/contracts";
import type { ChatState } from "../../shell/src/hooks/useChatState";

const flag = vi.hoisted(() => ({ value: true as boolean | null }));
vi.mock("@clerk/nextjs", () => ({ useOrganization: () => ({ organization: null }), useAuth: () => ({ userId: null, sessionId: null }) }));
vi.mock("../../shell/src/components/chat-provider-onboarding", () => ({ ChatProviderOnboarding: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("../../shell/src/components/chat/use-web-studio-v2-chat", () => ({ useWebStudioV2Chat: () => flag.value }));
vi.mock("../../shell/src/components/chat/web-projects", async (original) => ({
  ...await original<typeof import("../../shell/src/components/chat/web-projects")>(),
  useWebProjects: () => ({ identity: "owner", projects: [], loading: false, error: false, retry: () => {} }),
}));
const { WebChatTabSurface } = await import("../../shell/src/components/chat/WebChatTabSurface");
const { useChatSurfaceCommands } = await import("../../packages/ui/src/chat/chat-surface-commands");
const { studioCommands } = await import("../../packages/ui/src/studio/index");

const model = (id: string, displayName: string) => ({ id, displayName, availability: "available", capabilities: ["tools"], supportsVision: false, supportsToolUse: true });
const catalog = CanonicalProviderCatalogSchema.parse({
  revision: "web_studio_keys",
  drivers: [{ kind: "claude_code", displayName: "Claude", adapterVersion: "1.0.0", capabilityClass: "coding_agent" }],
  instances: [{
    id: "claude_default", driverKind: "claude_code", displayName: "Claude", availability: "available", connectionLabel: "Claude Max",
    workspaceRequirement: "project_optional", models: [model("opus-5", "Opus 5"), model("sonnet-5", "Sonnet 5")],
    options: [], skills: [], commands: [], setupActions: [],
    supports: { rootChat: true, resume: true, cancellation: true, attachments: ["file"], tools: [], approvals: true, userInput: false,
      worktrees: "optional", resources: ["project"], interactionModes: ["default"], permissionModes: ["supervised", "full_access"] },
    defaultSelection: { instanceId: "claude_default", model: "opus-5" },
    catalogRevision: "web_studio_keys",
  }],
});

function chatState(): ChatState {
  return {
    messages: [{ id: "msg_1", role: "user", content: "Inspect this run", timestamp: 1000 }], conversations: [], busy: true, connected: true,
    sessionId: "chat_keys", activeRunId: "run_keys", abortCurrent: vi.fn(),
    newChat: vi.fn(), switchConversation: vi.fn(), submitMessage: vi.fn(async () => true), setChatProject: vi.fn(),
    agentClient: {
      list: vi.fn(async () => ({ enabled: true, agents: [] })),
      search: vi.fn(async () => ({ enabled: true, resources: [{ kind: "chat", id: "chat_notes", label: "Meeting notes" }] })),
      catalog: vi.fn(), create: vi.fn(), update: vi.fn(), preview: vi.fn(),
    },
  } as unknown as ChatState;
}

function HostCommands() {
  useChatSurfaceCommands();
  return null;
}

function renderTab(chat: ChatState, active = true) {
  return render(<><HostCommands /><WebChatTabSurface chat={chat} active={active} visible={active} computerLabel="Main computer" /></>);
}

const composer = () => screen.getByRole("textbox", { name: "Message chat" });
const modelPickerKey = { key: "M", code: "KeyM", ctrlKey: true, altKey: true, shiftKey: true };

beforeEach(() => {
  flag.value = true;
  window.localStorage.clear();
  // The picker opens on request only when its trigger is laid out; jsdom lays nothing out.
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([new DOMRect(0, 0, 24, 24)] as unknown as DOMRectList);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () => Response.json(catalog)));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); studioCommands.clear(); });

describe("Web Studio Chat keys (Figma 3b.12)", () => {
  it("Esc in the composer stops the active run", async () => {
    const chat = chatState();
    renderTab(chat);
    fireEvent.keyDown(composer(), { key: "Escape" });
    expect(chat.abortCurrent).toHaveBeenCalledOnce();
  });

  // Fault: Esc closing the @ picker also stopped the run.
  it("Esc with the @ picker open closes the picker only", async () => {
    const chat = chatState();
    renderTab(chat);
    fireEvent.change(composer(), { target: { value: "ask @", selectionStart: 5 } });
    await screen.findByRole("listbox", { name: "Agents and Chat context" });
    fireEvent.keyDown(composer(), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("listbox", { name: "Agents and Chat context" })).toBeNull());
    expect(chat.abortCurrent).not.toHaveBeenCalled();
  });

  it("Esc after the @ picker loses focus dismisses the picker before Stop", async () => {
    const chat = chatState();
    renderTab(chat);
    fireEvent.change(composer(), { target: { value: "ask @", selectionStart: 5 } });
    await screen.findByRole("listbox", { name: "Agents and Chat context" });
    const model = screen.getByRole("button", { name: "Choose model and provider" });
    model.focus();
    fireEvent.keyDown(model, { key: "Escape" });
    expect(screen.queryByRole("listbox", { name: "Agents and Chat context" })).toBeNull();
    expect(chat.abortCurrent).not.toHaveBeenCalled();
  });

  it("the model picker key opens the picker; Esc then closes it and never stops the run", async () => {
    const chat = chatState();
    renderTab(chat);
    await waitFor(() => expect(screen.getByRole("button", { name: "Choose model and provider" }).querySelector('[data-slot="provider-model-label"]')).toHaveTextContent("Opus 5"));
    fireEvent.keyDown(composer(), modelPickerKey);
    const heading = await screen.findByRole("heading", { name: "Choose model" });
    fireEvent.keyDown(heading, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Choose model" })).toBeNull());
    expect(chat.abortCurrent).not.toHaveBeenCalled();
  });

  it("lists the Chat keys while the Chat tab is active, and nothing for an inactive tab or the classic Chat", async () => {
    renderTab(chatState());
    await waitFor(() => expect(studioCommands.get("chat.model-picker")).toBeDefined());
    expect(["chat.stop", "chat.model-picker", "chat.mention"].map((id) => studioCommands.get(id)?.shortcut))
      .toEqual(["Escape", "Mod+Shift+M", "@"]);
    expect(studioCommands.get("attention.approve")).toBeUndefined();
    cleanup();
    studioCommands.clear();

    for (const [studio, active] of [[true, false], [false, true]] as const) {
      flag.value = studio;
      const chat = chatState();
      renderTab(chat, active);
      fireEvent.keyDown(composer(), { key: "Escape" });
      expect(chat.abortCurrent).not.toHaveBeenCalled();
      expect(studioCommands.get("chat.stop")).toBeUndefined();
      cleanup();
    }
  });
});
