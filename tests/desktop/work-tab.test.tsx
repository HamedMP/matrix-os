// @vitest-environment jsdom

import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { CanonicalChatNavigationResponseSchema, FUNDED_AI_READINESS_TIMEOUTS, type CanonicalChatRecord } from "@matrix-os/contracts";
import { effectiveNarrowPane } from "@desktop/renderer/src/features/work/work-responsive-layout";
import { HostedWorkSidebar } from "@desktop/renderer/src/features/work/HostedWorkSidebar";
import { WorkSurfaceRuntimeProvider } from "@desktop/renderer/src/features/work/WorkSurfaceRuntime";
import WorkTab from "@desktop/renderer/src/features/work/WorkTab";
import { desktopProviderCatalogCache, stopDesktopProviderCatalogCoordinator } from "@desktop/renderer/src/features/chat/provider-catalog-coordinator";
import { useChatComposerDrafts } from "@desktop/renderer/src/features/chat/use-chat-composer-drafts";
import { BotHeaderBindingContext, SurfaceChromeContext, type BotHeaderBindingReport, type SurfaceChromeSpec } from "@desktop/renderer/src/features/desktop-shell/SurfaceChrome";
import { CanonicalChatWorkspace } from "@desktop/renderer/src/features/chat/CanonicalChatWorkspace";
import { createCanonicalChatWorkspaceClient, providerCatalog } from "./canonical-chat-workspace-test-utils";
import { canonicalChatProviderCatalogPath } from "../../packages/ui/src/provider-projection-paths";
import { clientFixture, saved } from "./chat-agents-fixture";
import type { CanonicalChatClient } from "@desktop/renderer/src/lib/canonical-chat-client";
import { useBoard, type Project } from "@desktop/renderer/src/stores/board";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useCodingAgentWorkspace } from "@desktop/renderer/src/stores/coding-agent-workspace";
import { useProjectView } from "@desktop/renderer/src/stores/project-view";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { useUi } from "@desktop/renderer/src/stores/ui";
import { requestChatAction } from "@matrix-os/ui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const inspectorProps = vi.hoisted(() => ({
  active: [] as boolean[],
  showTabRequests: [] as Array<{ id: number; tab: string } | undefined>,
}));
const stableDraftClient = {};
function DraftHarness({ chatId }: { chatId?: string }) {
  const draft = useChatComposerDrafts({ clientIdentity: stableDraftClient, chatId, projectId: null, conversation: Boolean(chatId) });
  return <>
    <input aria-label="Chat draft" value={draft.text} onChange={(event) => draft.setText(event.target.value)} />
    <button onClick={() => draft.setReferenceTokens([{ type: "resource", resource: {
      kind: "file", id: "readme", label: "README.md",
    } }])}>Attach draft reference</button>
    <output aria-label="Draft references">{draft.referenceTokens.length}</output>
  </>;
}
const chatTabProps = vi.hoisted(() => ({
  contentClient: null as CanonicalChatClient | null,
  bindingReporters: [] as Array<(binding: BotHeaderBindingReport) => () => void>,
  tabIds: [] as Array<string | undefined>,
  draftRequests: [] as Array<{ id: number; text: string } | null | undefined>,
}));
const eventSourceProps = vi.hoisted(() => ({ rail: [] as unknown[], chat: [] as unknown[], project: [] as unknown[], agentStarts: [] as Array<(text: string) => void> }));
const chatEventSourceFactory = vi.hoisted(() => ({
  sources: [] as Array<{
    subscribe: ReturnType<typeof vi.fn>;
    start: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
  }>,
}));

vi.mock("@desktop/renderer/src/lib/canonical-chat-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@desktop/renderer/src/lib/canonical-chat-client")>();
  return {
    ...actual,
    createCanonicalChatEventSource: () => {
      let disposed = false;
      const source = {
        subscribe: vi.fn(() => {
          if (disposed) throw new Error("Chat event source is disposed");
          return { dispose: vi.fn() };
        }),
        start: vi.fn(async () => undefined),
        dispose: vi.fn(() => { disposed = true; }),
      };
      chatEventSourceFactory.sources.push(source);
      return source;
    },
  };
});

vi.mock("@desktop/renderer/src/features/work/WorkRail", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@desktop/renderer/src/features/work/WorkRail")>();
  return {
    ...actual,
    WorkRail: (props: React.ComponentProps<typeof actual.WorkRail> & { eventSource?: unknown }) => {
      eventSourceProps.rail.push(props.eventSource);
      if (props.onStartAgentChat) eventSourceProps.agentStarts.push(props.onStartAgentChat);
      return <actual.WorkRail {...props} />;
    },
  };
});

vi.mock("@desktop/renderer/src/features/chat/ChatTab", () => ({
  default: function MockChatTab({
    tabId,
    initialChatId,
    eventSource,
    renderInspector,
    inspectorExclusive,
    draftRequest,
  }: {
    tabId?: string;
    initialChatId?: string;
    eventSource?: unknown;
    renderInspector?: (detail: unknown) => React.ReactNode;
    inspectorExclusive?: boolean;
    draftRequest?: { id: number; text: string } | null;
  }) {
    const report = React.useContext(BotHeaderBindingContext);
    React.useEffect(() => { if (report) chatTabProps.bindingReporters.push(report); }, [report]);
    chatTabProps.tabIds.push(tabId);
    chatTabProps.draftRequests.push(draftRequest);
    eventSourceProps.chat.push(eventSource);
    if (chatTabProps.contentClient) return <CanonicalChatWorkspace client={chatTabProps.contentClient}
      initialChatId={initialChatId} initialView="conversation" active catalog={providerCatalog} externalNavigation />;
    return (
      <>
        <main aria-hidden={inspectorExclusive || undefined}>Chat center
          <DraftHarness chatId={initialChatId} />
        </main>
        {renderInspector?.({ record: { chat: { id: "chat_global" } }, activities: [] })}
      </>
    );
  },
}));
vi.mock("@desktop/renderer/src/features/project/ProjectChatsView", () => ({
  default: ({
    initialChatId,
    eventSource,
    renderInspector,
    inspectorExclusive,
  }: {
    initialChatId?: string;
    eventSource?: unknown;
    renderInspector?: (detail: unknown) => React.ReactNode;
    inspectorExclusive?: boolean;
  }) => {
    eventSourceProps.project.push(eventSource);
    return (
      <>
        <main aria-hidden={inspectorExclusive || undefined}>Project center<DraftHarness chatId={initialChatId} /></main>
        {renderInspector?.({ record: { chat: { id: "chat_alpha" } }, activities: [] })}
      </>
    );
  },
}));
vi.mock("@desktop/renderer/src/features/project/ProjectsIndex", () => ({
  default: () => <main>Projects center</main>,
}));
vi.mock("@desktop/renderer/src/features/work/WorkFilesInspector", () => ({
  WorkFilesInspector: ({
    active,
    onClose,
    closeLabel,
    closeButtonRef,
    resolveDraftChatId,
    onDraftTerminalCreated,
    showTabRequest,
  }: {
    active: boolean;
    onClose?: () => void;
    closeLabel?: string;
    closeButtonRef?: React.Ref<HTMLButtonElement>;
    resolveDraftChatId?: () => Promise<string | null>;
    onDraftTerminalCreated?: (chatId: string, session: { id: string; name: string; status: "running"; attachable: true; createdAt: string; updatedAt: string }) => void;
    showTabRequest?: { id: number; tab: string };
  }) => {
    inspectorProps.active.push(active);
    inspectorProps.showTabRequests.push(showTabRequest);
    return (
      <aside aria-label="Chat inspector" data-active={String(active)}>
        <button type="button">Inspector action</button>
        {resolveDraftChatId && onDraftTerminalCreated ? (
          <button type="button" onClick={() => {
            void resolveDraftChatId().then((chatId) => {
              if (!chatId) return;
              onDraftTerminalCreated(chatId, {
                id: "chat-draft-terminal",
                name: "chat-draft-terminal",
                status: "running",
                attachable: true,
                createdAt: "2026-08-28T10:00:00.000Z",
                updatedAt: "2026-08-28T10:00:00.000Z",
              });
            });
          }}>Create draft terminal</button>
        ) : null}
        {onClose ? (
          <button ref={closeButtonRef} type="button" aria-label={closeLabel} aria-expanded="true" onClick={onClose}>Close</button>
        ) : null}
      </aside>
    );
  },
}));

const resizeObserverEntries: Array<{
  callback: ResizeObserverCallback;
  elements: Set<Element>;
}> = [];
let initialWorkWidth = 1_400;
const originalClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;

class WorkResizeObserver implements ResizeObserver {
  private readonly entry: (typeof resizeObserverEntries)[number];
  constructor(callback: ResizeObserverCallback) {
    this.entry = { callback, elements: new Set() };
    resizeObserverEntries.push(this.entry);
  }
  observe(element: Element) { this.entry.elements.add(element); }
  unobserve(element: Element) { this.entry.elements.delete(element); }
  disconnect() { this.entry.elements.clear(); }
  takeRecords() { return []; }
}

function resizeWork(width: number) {
  initialWorkWidth = width;
  const observer = resizeObserverEntries.find((entry) => (
    [...entry.elements].some((element) => element.hasAttribute("data-layout"))
  ));
  if (!observer) throw new Error("Work ResizeObserver was not registered");
  const entry = { contentRect: { width } } as unknown as ResizeObserverEntry;
  act(() => observer.callback([entry], {} as ResizeObserver));
}

const alpha: Project = {
  id: "project_alpha_id",
  slug: "alpha",
  name: "Alpha",
  kind: "folder",
};

function chat(id: string, title: string, projectId?: string): CanonicalChatRecord {
  return {
    chat: {
      id,
      ownerScope: { type: "personal", ownerId: "owner_test" },
      title,
      lifecycle: "active",
      attention: "none",
      revision: 1,
      messageCount: 1,
      userState: { readThroughSeq: 0, pinned: false, muted: false },
      createdAt: "2026-08-28T10:00:00.000Z",
      updatedAt: "2026-08-28T10:00:00.000Z",
    },
    ...(projectId ? { projectId } : {}),
  };
}

const globalChat = chat("chat_global", "Global chat");
function botContentClient(directBot: () => Promise<string | null>) {
  const content = createCanonicalChatWorkspaceClient();
  vi.mocked(content.getDetail).mockResolvedValue({ record: globalChat, messages: [], turns: [], runs: [], activities: [] });
  const agents = clientFixture();
  agents.list.mockResolvedValue({ enabled: true, agents: [{ ...saved, recipeRef: { recipeId: "writer", version: "1" } }] });
  agents.bots = { directBot, interactions: vi.fn(async () => []), tasks: vi.fn(async () => []),
    authority: vi.fn(async () => ({ grants: [], connections: [], routines: [], pendingInteractions: [], memory: { items: [] } })) } as never;
  content.agents = agents;
  return content;
}
const projectChat = chat("chat_alpha", "Alpha chat", "project_alpha_id");

// Done is quiet and closed on a fresh session. These tests exercise selected
// Chat routing, event ownership, and inspector controls after the user expands
// its history, rather than relying on the previous open-by-default presentation.
async function showGlobalChatRow() {
  const done = await screen.findByRole("button", { name: "Done" }, { timeout: 5_000 });
  if (done.getAttribute("aria-expanded") === "false") fireEvent.click(done);
  return screen.findByRole("button", { name: "Global chat" }, { timeout: 5_000 });
}

function activeWorkTab() {
  return useTabs.getState().tabs.find((tab) => tab.id === useTabs.getState().activeTabId);
}

describe("WorkTab rail integration", () => {
  it("creates a recipe bot from the warm catalog after its background refresh fails", async () => {
    const api = useConnection.getState().api!;
    const originalGet = api.get;
    let failDiscovery!: (error: Error) => void;
    const discovery = new Promise<never>((_resolve, reject) => { failDiscovery = reject; });
    api.get = vi.fn(async (path: string) => {
      if (path === canonicalChatProviderCatalogPath()) return providerCatalog;
      if (path === canonicalChatProviderCatalogPath(true)) return discovery;
      if (path === "/api/chat-agents/bot-recipes") return { recipes: [{ recipeId: "competitor-watch", version: "1", name: "Competitor Watch", description: "Watch pages", output: "Change report" }] };
      return originalGet(path);
    }) as typeof api.get;
    api.post = vi.fn(async () => ({ chatId: "chat_bot_created", operation: "created", agent: { id: "bot_competitor1", name: "Competitor Watch", avatarSeed: "a".repeat(16), revision: 1, status: "active" } })) as typeof api.post;
    render(<WorkTab route="chat" active />);
    fireEvent.click(await screen.findByRole("button", { name: "Add new agent" }));
    const recipe = (await screen.findByText("Watch pages")).closest("article")!;
    const create = within(recipe).getByRole("button", { name: "Use Competitor Watch" });
    expect((create as HTMLButtonElement).disabled).toBe(false);
    HTMLDialogElement.prototype.showModal = function() { this.setAttribute("open", ""); };
    HTMLDialogElement.prototype.close = function() { this.removeAttribute("open"); };
    fireEvent.click(create);
    const model = screen.getByRole("combobox", { name: "Bot model" });
    await waitFor(() => expect(api.get).toHaveBeenCalledWith(canonicalChatProviderCatalogPath(true),
      expect.objectContaining({ timeoutMs: FUNDED_AI_READINESS_TIMEOUTS.rendererRequestMs })));
    // A routine refresh must not hide the last trusted model catalogue or block creation.
    expect((model as HTMLSelectElement).disabled).toBe(false);
    await act(async () => failDiscovery(new Error("catalog unavailable")));
    await waitFor(() => expect(desktopProviderCatalogCache.getSnapshot().refreshError).not.toBeNull());
    expect((model as HTMLSelectElement).disabled).toBe(false);
    fireEvent.change(model, { target: { value: "" } });
    expect((screen.getByRole("button", { name: "Create bot" }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Create bot" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/chat-agents/instantiate", expect.objectContaining({
      selection: { instanceId: "matrix_bot_default", model: "auto" },
    })));
    await waitFor(() => expect(activeWorkTab()?.chatId).toBe("chat_bot_created"));
    expect(activeWorkTab()?.chatView).toBe("conversation");
    expect(vi.mocked(api.post).mock.calls.filter(([path]) => path === "/api/chat-agents/instantiate")).toHaveLength(1);
  });

  it("keeps recipe Agent creation blocked when the first host catalog read fails", async () => {
    const api = useConnection.getState().api!;
    const originalGet = api.get;
    let failDiscovery!: (error: Error) => void;
    const discovery = new Promise<never>((_resolve, reject) => { failDiscovery = reject; });
    api.get = vi.fn(async (path: string) => {
      if (path === canonicalChatProviderCatalogPath()) return discovery;
      if (path === "/api/chat-agents/bot-recipes") return { recipes: [{ recipeId: "competitor-watch", version: "1", name: "Competitor Watch", description: "Watch pages", output: "Change report" }] };
      return originalGet(path);
    }) as typeof api.get;
    api.post = vi.fn(async () => ({ chatId: "chat_must_not_exist" })) as typeof api.post;

    render(<WorkTab route="chat" active />);
    fireEvent.click(await screen.findByRole("button", { name: "Add new agent" }));
    const recipe = (await screen.findByText("Watch pages")).closest("article")!;
    HTMLDialogElement.prototype.showModal = function() { this.setAttribute("open", ""); };
    HTMLDialogElement.prototype.close = function() { this.removeAttribute("open"); };
    fireEvent.click(within(recipe).getByRole("button", { name: "Use Competitor Watch" }));
    const model = screen.getByRole("combobox", { name: "Bot model" });
    await waitFor(() => expect(api.get).toHaveBeenCalledWith(canonicalChatProviderCatalogPath(),
      expect.objectContaining({ timeoutMs: FUNDED_AI_READINESS_TIMEOUTS.rendererRequestMs })));
    expect((model as HTMLSelectElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Create bot" }));
    fireEvent.submit(model.closest("form")!);
    expect(vi.mocked(api.post).mock.calls.filter(([path]) => path === "/api/chat-agents/instantiate")).toHaveLength(0);

    await act(async () => failDiscovery(new Error("catalog unavailable")));
    await waitFor(() => expect(desktopProviderCatalogCache.getSnapshot().refreshError).not.toBeNull());
    expect((model as HTMLSelectElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Create bot" }));
    fireEvent.submit(model.closest("form")!);
    expect(vi.mocked(api.post).mock.calls.filter(([path]) => path === "/api/chat-agents/instantiate")).toHaveLength(0);
  });

  it("blocks recipe Agent creation as soon as provider settings suspend catalog trust", async () => {
    const api = useConnection.getState().api!;
    const originalGet = api.get;
    const pendingRefresh = new Promise<never>(() => undefined);
    api.get = vi.fn(async (path: string) => {
      if (path === canonicalChatProviderCatalogPath()) return providerCatalog;
      if (path === canonicalChatProviderCatalogPath(true)) return pendingRefresh;
      if (path === "/api/chat-agents/bot-recipes") return { recipes: [{ recipeId: "competitor-watch", version: "1", name: "Competitor Watch", description: "Watch pages", output: "Change report" }] };
      return originalGet(path);
    }) as typeof api.get;
    api.post = vi.fn(async () => ({ chatId: "chat_must_not_exist" })) as typeof api.post;

    render(<WorkTab route="chat" active />);
    fireEvent.click(await screen.findByRole("button", { name: "Add new agent" }));
    const recipe = (await screen.findByText("Watch pages")).closest("article")!;
    HTMLDialogElement.prototype.showModal = function() { this.setAttribute("open", ""); };
    HTMLDialogElement.prototype.close = function() { this.removeAttribute("open"); };
    fireEvent.click(within(recipe).getByRole("button", { name: "Use Competitor Watch" }));
    const model = screen.getByRole("combobox", { name: "Bot model" });
    await waitFor(() => expect((model as HTMLSelectElement).disabled).toBe(false));

    act(() => useConnection.setState({ providerCatalogGeneration: 1 }));
    await waitFor(() => expect(desktopProviderCatalogCache.getSnapshot().authoritySuspended).toBe(true));
    expect((model as HTMLSelectElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Create bot" }));
    fireEvent.submit(model.closest("form")!);
    expect(vi.mocked(api.post).mock.calls.filter(([path]) => path === "/api/chat-agents/instantiate")).toHaveLength(0);
  });

  beforeEach(() => {
    stopDesktopProviderCatalogCoordinator();
    resizeObserverEntries.length = 0;
    inspectorProps.active = [];
    inspectorProps.showTabRequests = [];
    chatTabProps.tabIds = [];
    chatTabProps.contentClient = null;
    chatTabProps.bindingReporters = [];
    chatTabProps.draftRequests = [];
    eventSourceProps.rail = [];
    eventSourceProps.chat = [];
    eventSourceProps.project = [];
    eventSourceProps.agentStarts = [];
    chatEventSourceFactory.sources = [];
    initialWorkWidth = 1_400;
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get: () => initialWorkWidth,
    });
    HTMLElement.prototype.getBoundingClientRect = () => ({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      bottom: 800,
      right: initialWorkWidth,
      width: initialWorkWidth,
      height: 800,
      toJSON: () => ({}),
    });
    globalThis.ResizeObserver = WorkResizeObserver;
    const get = vi.fn(async (path: string) => {
      if (path === "/api/chat-navigation?version=1&limit=100") {
        return CanonicalChatNavigationResponseSchema.parse({
          version: 1,
          truncated: false,
          items: [projectChat, globalChat].map(record => {
            const { id, title, titleVersion, activityAt, lifecycle, attention, revision, messageCount, userState, createdAt, updatedAt } = record.chat;
            return {
              chat: { id, title, titleVersion, activityAt, lifecycle, attention, revision, messageCount, userState, createdAt, updatedAt },
              projectId: record.projectId,
              readState: { version: 0, unread: false, markedUnread: false, latestIncomingSeq: 0, readThroughSeq: 0 },
              classification: { kind: "ordinary" },
              persistence: "personal",
            };
          }),
        });
      }
      if (path === "/api/chat-agents?includeManagedCustomRecoveries=true") return { enabled: true, agents: [], managedCustomRecoveries: [] };
      if (/^\/api\/chats\/[^/]+\/bot$/.test(path)) return { agentId: null };
      if (/^\/api\/chats\/(?:chat_global|chat_alpha)\?/.test(path)) return {
        record: path.startsWith("/api/chats/chat_alpha?") ? projectChat : globalChat,
        messages: [],
        turns: [],
        runs: [],
        activities: [],
      };
      if (path.startsWith("/api/chats")) return { items: [projectChat, globalChat] };
      throw new Error("Unexpected WorkTab test request");
    });
    useConnection.setState({
      ...useConnection.getInitialState(),
      status: "signed-in",
      runtimeSlot: "primary",
      authGeneration: 1,
      api: {
        baseUrl: "https://matrix.test",
        get,
        post: vi.fn(async (path: string) => {
          if (path === "/api/chats?readStateVersion=1&importSourceVersion=1") return chat("chat_draft_terminal", "New chat");
          throw new Error("Unexpected WorkTab test request");
        }),
        patch: vi.fn(async (path: string, body: unknown) => {
          if (path === "/api/chats/chat_global/title?readStateVersion=1&importSourceVersion=1") return {
            ...globalChat,
            chat: {
              ...globalChat.chat,
              title: (body as { title: string }).title,
              revision: globalChat.chat.revision + 1,
            },
          };
          throw new Error("Unexpected WorkTab test request");
        }),
        delete: vi.fn(),
      } as never,
    }, true);
    useBoard.setState({ ...useBoard.getInitialState(), projects: [alpha], projectsStatus: "ready" }, true);
    useProjectView.setState(useProjectView.getInitialState(), true);
    useTabs.setState(useTabs.getInitialState(), true);
    useUi.setState(useUi.getInitialState(), true);
  });

  it("routes Add new into Templates while preserving the current Chat", async () => {
    render(<WorkTab route="chat" active initialChatId="chat_global" initialChatView="conversation" />);
    fireEvent.click(await screen.findByRole("button", { name: "Add new agent" }));
    await screen.findByText("What should your agent do?");
    expect(chatTabProps.draftRequests.filter(Boolean)).toEqual([]);
  });

  it("loads project navigation on a cold Chat start without opening Sidebar or the context picker", async () => {
    useBoard.setState({ projects: [], projectsStatus: "idle" });
    const api = useConnection.getState().api!;
    const get = vi.mocked(api.get);
    const original = get.getMockImplementation()!;
    get.mockImplementation(async path => path === "/api/workspace/projects" ? { projects: [alpha] } : original(path));
    render(<WorkTab route="chat" active initialChatView="draft" />);
    expect(await screen.findByRole("button", { name: "Alpha", exact: true })).toBeTruthy();
    expect(get.mock.calls.filter(([path]) => path === "/api/workspace/projects")).toHaveLength(1);
    expect(useBoard.getState().projectsStatus).toBe("ready");
  });

  afterEach(() => {
    cleanup();
    stopDesktopProviderCatalogCoordinator();
    if (originalClientWidth) Object.defineProperty(HTMLElement.prototype, "clientWidth", originalClientWidth);
    HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect;
  });

  it("forwards the owning top-level tab id to the Global Chat route", () => {
    render(<WorkTab tabId="chat-tab-2" route="chat" active />);

    expect(chatTabProps.tabIds).toContain("chat-tab-2");
  });

  it("does not carry an unconsumed standalone draft intent into another authenticated runtime", async () => {
    render(<WorkTab route="chat" active initialChatView="draft" />);
    const retainedStart = eventSourceProps.agentStarts.at(-1)!;
    fireEvent.click(screen.getByRole("button", { name: "New chat", exact: true }));
    expect(chatTabProps.draftRequests.at(-1)).toMatchObject({ text: "", id: 1 });
    act(() => useConnection.setState({ authGeneration: 2, runtimeSlot: "preview" }));
    expect(chatTabProps.draftRequests.at(-1)).toBeNull();
    const tabs = useTabs.getState().tabs;
    const focusRequest = useCodingAgentWorkspace.getState().composerFocusRequestId;
    act(() => retainedStart("Late old-runtime result"));
    expect(useTabs.getState().tabs).toBe(tabs);
    expect(useCodingAgentWorkspace.getState().composerFocusRequestId).toBe(focusRequest);
    expect(chatTabProps.draftRequests.at(-1)).toBeNull();
    await act(async () => undefined);
  });

  it.each(["chat", "project"] as const)("preserves drafts across Chat A, Chat B, and New Chat in the %s route", async (route) => {
    const surface = (chatId?: string) => <WorkTab route={route} projectSlug={route === "project" ? "alpha" : undefined}
      active initialChatId={chatId} initialChatView={chatId ? "conversation" : "draft"} />;
    const view = render(surface("chat_global"));
    const input = () => screen.getByRole("textbox", { name: "Chat draft" }) as HTMLInputElement;
    fireEvent.change(input(), { target: { value: "unsent draft a" } });
    fireEvent.click(screen.getByRole("button", { name: "Attach draft reference" }));
    view.rerender(surface("chat_other"));
    expect(input().value).toBe("");
    expect(screen.getByLabelText("Draft references").textContent).toBe("0");
    fireEvent.change(input(), { target: { value: "unsent draft b" } });
    view.rerender(surface());
    expect(input().value).toBe("");
    fireEvent.change(input(), { target: { value: "new chat draft" } });
    view.rerender(surface("chat_global"));
    expect(input().value).toBe("unsent draft a");
    expect(screen.getByLabelText("Draft references").textContent).toBe("1");
    view.rerender(surface("chat_other"));
    expect(input().value).toBe("unsent draft b");
    view.rerender(surface());
    expect(input().value).toBe("new chat draft");
    act(() => useConnection.setState({ authGeneration: 2 }));
    expect(input().value).toBe("");
    expect(screen.getByLabelText("Draft references").textContent).toBe("0");
    fireEvent.change(input(), { target: { value: "different account draft" } });
    act(() => useConnection.setState({ runtimeSlot: "secondary" }));
    expect(input().value).toBe("");
    await act(async () => undefined);
  });

  it("owns one shared Chat event source across rail and content and replaces it on runtime identity changes", async () => {
    const view = render(<WorkTab route="chat" active initialChatId="chat_global" initialChatView="conversation" />);
    await showGlobalChatRow();

    expect(chatEventSourceFactory.sources).toHaveLength(1);
    const firstSource = chatEventSourceFactory.sources[0];
    expect(firstSource).toBeDefined();
    expect(eventSourceProps.rail.at(-1)).toBe(firstSource);
    expect(eventSourceProps.chat.at(-1)).toBe(firstSource);

    view.rerender(<WorkTab route="project" projectSlug="alpha" active initialChatId="chat_alpha" initialChatView="conversation" />);
    await screen.findByText("Project center");
    expect(chatEventSourceFactory.sources).toHaveLength(1);
    expect(eventSourceProps.rail.at(-1)).toBe(firstSource);
    expect(eventSourceProps.project.at(-1)).toBe(firstSource);

    act(() => useConnection.setState({ authGeneration: 2 }));
    await waitFor(() => expect(chatEventSourceFactory.sources).toHaveLength(2));
    const secondSource = chatEventSourceFactory.sources[1];
    expect(firstSource?.dispose).toHaveBeenCalledTimes(1);
    expect(eventSourceProps.rail.at(-1)).toBe(secondSource);
    expect(eventSourceProps.project.at(-1)).toBe(secondSource);

    act(() => useConnection.setState({ runtimeSlot: "secondary" }));
    await waitFor(() => expect(chatEventSourceFactory.sources).toHaveLength(3));
    const thirdSource = chatEventSourceFactory.sources[2];
    expect(secondSource?.dispose).toHaveBeenCalledTimes(1);
    expect(eventSourceProps.rail.at(-1)).toBe(thirdSource);
    expect(eventSourceProps.project.at(-1)).toBe(thirdSource);

    view.unmount();
    await waitFor(() => expect(thirdSource?.dispose).toHaveBeenCalledTimes(1));
  });

  it("keeps the shared Chat event source alive through the StrictMode effect replay", async () => {
    const view = render(
      <React.StrictMode>
        <WorkTab route="chat" active initialChatId="chat_global" initialChatView="conversation" />
      </React.StrictMode>,
    );

    await showGlobalChatRow();
    expect(chatEventSourceFactory.sources).toHaveLength(2);
    const committedSource = chatEventSourceFactory.sources.find((source) => source.subscribe.mock.calls.length > 0);
    const discardedSource = chatEventSourceFactory.sources.find((source) => source !== committedSource);
    expect(discardedSource?.start).not.toHaveBeenCalled();
    expect(discardedSource?.subscribe).not.toHaveBeenCalled();
    expect(committedSource?.subscribe).toHaveBeenCalled();
    expect(committedSource?.dispose).not.toHaveBeenCalled();

    view.unmount();
    await waitFor(() => expect(committedSource?.dispose).toHaveBeenCalledTimes(1));
  });

  it("opens a Global draft and the existing Create Project dialog state", async () => {
    useTabs.getState().openTab({ kind: "work", title: "Chat", workRoute: "projects", closable: false });
    const view = render(<WorkTab route="projects" active />);
    await showGlobalChatRow();

    const previousFocusRequestId = useCodingAgentWorkspace.getState().composerFocusRequestId;
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    expect(activeWorkTab()).toMatchObject({
      kind: "work",
      workRoute: "chat",
      chatView: "draft",
      chatId: undefined,
      projectSlug: undefined,
    });
    expect(useCodingAgentWorkspace.getState().composerFocusRequestId).toBe(previousFocusRequestId + 1);
    view.rerender(<WorkTab route="chat" initialChatView="draft" active />);
    expect(chatTabProps.draftRequests.at(-1)).toMatchObject({ text: "", resources: [] });
    const firstDraftId = chatTabProps.draftRequests.at(-1)?.id;
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    expect(chatTabProps.draftRequests.at(-1)?.id).not.toBe(firstDraftId);


    fireEvent.click(screen.getByRole("button", { name: "Create project" }));
    expect(useUi.getState().createProjectOpen).toBe(true);
  });

  it("opens a distinct Project draft from the same overview and retains its unsent text", async () => {
    useTabs.getState().openTab({ kind: "work", title: "Chat", workRoute: "project", projectSlug: "alpha", chatView: "index", closable: false });
    const view = render(<WorkTab route="project" projectSlug="alpha" initialChatView="index" active />);
    await screen.findByRole("heading", { name: "Alpha" });
    fireEvent.change(screen.getByRole("textbox", { name: "Chat draft" }), { target: { value: "Unsent project plan" } });
    const focusRequest = useCodingAgentWorkspace.getState().composerFocusRequestId;
    fireEvent.click(screen.getByRole("button", { name: "New chat in Alpha" }));
    expect(activeWorkTab()).toMatchObject({ workRoute: "project", projectSlug: "alpha", chatView: "draft", chatId: undefined });
    expect(useCodingAgentWorkspace.getState().composerFocusRequestId).toBe(focusRequest + 1);
    view.rerender(<WorkTab route="project" projectSlug="alpha" initialChatView={activeWorkTab()!.chatView} active />);
    expect(screen.queryByRole("heading", { name: "Alpha" })).toBeNull();
    expect((screen.getByRole("textbox", { name: "Chat draft" }) as HTMLInputElement).value).toBe("Unsent project plan");
    expect(useConnection.getState().api?.post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Alpha", exact: true }));
    expect(activeWorkTab()?.chatView).toBe("index");
  });

  it("clears the old Chat for Project compose and does not expose Board", async () => {
    useTabs.getState().openTab({
      kind: "work",
      title: "Chat",
      workRoute: "project",
      projectSlug: "alpha",
      chatId: "chat_alpha",
      chatView: "conversation",
      closable: false,
    });
    render(
      <WorkTab
        route="project"
        projectSlug="alpha"
        active
        initialChatId="chat_alpha"
        initialChatView="conversation"
      />,
    );
    await screen.findByRole("button", { name: "Alpha" });
    fireEvent.click(screen.getByRole("button", { name: "Expand Alpha chats" }));

    fireEvent.click(screen.getByRole("button", { name: "New chat in Alpha" }));
    expect(activeWorkTab()).toMatchObject({
      kind: "work",
      workRoute: "project",
      projectSlug: "alpha",
      chatId: undefined,
      chatView: "draft",
    });
    expect(useProjectView.getState().viewFor("alpha")).toBe("chats");

    expect(screen.queryByRole("button", { name: "Open Alpha board" })).toBeNull();
    expect(useProjectView.getState().viewFor("alpha")).toBe("chats");
  });

  it("selects Global and Project Chats in the retained Work route", async () => {
    useTabs.getState().openTab({ kind: "work", title: "Chat", workRoute: "projects", closable: false });
    render(<WorkTab route="projects" active />);
    await showGlobalChatRow();

    fireEvent.click(screen.getByRole("button", { name: "Global chat" }));
    await waitFor(() => expect(activeWorkTab()).toMatchObject({
      kind: "work",
      workRoute: "chat",
      chatId: "chat_global",
      chatView: "conversation",
      projectSlug: undefined,
    }));

    fireEvent.click(screen.getByRole("button", { name: "Expand Alpha chats" }));
    expect(screen.getAllByRole("button", { name: "Alpha chat" })).toHaveLength(2);
    fireEvent.click(screen.getAllByRole("button", { name: "Alpha chat" })[0]!);
    await waitFor(() => expect(activeWorkTab()).toMatchObject({
      kind: "work",
      workRoute: "project",
      projectSlug: "alpha",
      chatId: "chat_alpha",
      chatView: "conversation",
    }));
    expect(useProjectView.getState().viewFor("alpha")).toBe("chats");
    expect(useTabs.getState().tabs).toHaveLength(1);
  });

  it("returns the retained Work route to a draft after deleting its active Chat", async () => {
    initialWorkWidth = 900;
    useTabs.getState().openTab({
      kind: "work",
      title: "Chat",
      workRoute: "chat",
      chatId: "chat_global",
      chatView: "conversation",
      closable: false,
    });
    const view = render(
      <WorkTab
        route="chat"
        active
        initialChatId="chat_global"
        initialChatView="conversation"
      />,
    );
    await showGlobalChatRow();

    fireEvent.pointerDown(screen.getByRole("button", { name: "Actions for Global chat" }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete chat" }));

    await waitFor(() => expect(activeWorkTab()).toMatchObject({
      kind: "work",
      workRoute: "chat",
      chatView: "draft",
      chatId: undefined,
    }));
    view.rerender(<WorkTab route="chat" active initialChatView="draft" />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Show inspector" })).toBeTruthy());
    expect(screen.getByRole("navigation", { name: "Chat navigation" })).toBeTruthy();
  });

  it("collapses the medium inspector behind an accessible control and restores focus", async () => {
    render(
      <WorkTab
        route="chat"
        active
        initialChatId="chat_global"
        initialChatView="conversation"
      />,
    );
    await showGlobalChatRow();

    resizeWork(900);

    const showTools = screen.getByRole("button", { name: "Show inspector" });
    expect(showTools.getAttribute("aria-expanded")).toBe("false");
    expect(showTools.getAttribute("aria-controls")).toBe("work-inspector");
    expect(screen.queryByRole("complementary", { name: "Chat inspector" })).toBeNull();
    expect(screen.getByRole("complementary", { name: "Chat inspector", hidden: true }).getAttribute("data-active")).toBe("false");

    fireEvent.click(showTools);

    const hideTools = screen.getByRole("button", { name: "Hide inspector" });
    expect(document.activeElement).toBe(hideTools);
    expect(screen.queryByRole("button", { name: "Close inspector" })).toBeNull();
    expect(screen.getByRole("complementary", { name: "Chat inspector" }).getAttribute("data-active")).toBe("true");
    expect(screen.queryByRole("button", { name: "Dismiss inspector" })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Chat navigation" })).toBeNull();

    fireEvent.click(hideTools);

    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show inspector" })));
    expect(inspectorProps.active.at(-1)).toBe(false);
  });

  it("shows only the inspector below a 740px main pane and docks it at 740px", async () => {
    render(<WorkTab route="chat" active initialChatId="chat_global" initialChatView="conversation" />);
    await showGlobalChatRow();

    resizeWork(739);
    fireEvent.click(screen.getByRole("button", { name: "Show inspector" }));

    const exclusiveInspector = screen.getByRole("complementary", { name: "Chat inspector" }).parentElement as HTMLElement;
    expect(screen.getByRole("main", { hidden: true }).getAttribute("aria-hidden")).toBe("true");
    expect(exclusiveInspector.className).toContain("w-full");
    expect(exclusiveInspector.style.width).toBe("");

    fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));
    resizeWork(740);
    fireEvent.click(screen.getByRole("button", { name: "Show inspector" }));

    const sideBySideInspector = screen.getByRole("complementary", { name: "Chat inspector" }).parentElement as HTMLElement;
    expect(screen.getByRole("main").getAttribute("aria-hidden")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Chat navigation" })).toBeNull();
    expect(sideBySideInspector.className).toContain("shrink-0");
    expect(sideBySideInspector.style.width).toBe("344px");
  });

  it.each([
    ["draft", { route: "chat" as const, initialChatId: undefined, initialChatView: "draft" as const }, true],
    ["index", { route: "chat" as const, initialChatId: undefined, initialChatView: "index" as const }, true],
    ["Projects", { route: "projects" as const, initialChatId: undefined, initialChatView: undefined }, false],
  ])("returns a stale narrow inspector to Chat when rerendered as %s", async (_name, nextProps, inspectorRemainsMounted) => {
    const view = render(
      <WorkTab route="chat" active initialChatId="chat_global" initialChatView="conversation" />,
    );
    await showGlobalChatRow();
    resizeWork(640);
    fireEvent.click(screen.getByRole("button", { name: "Show inspector" }));
    expect(screen.getByRole("main", { hidden: true }).getAttribute("aria-hidden")).toBe("true");

    view.rerender(<WorkTab {...nextProps} active />);
    await act(async () => { await Promise.resolve(); });

    expect(screen.getByRole("main").getAttribute("aria-hidden")).toBeNull();
    expect(screen.queryByRole("complementary", { name: "Chat inspector" })).toBeNull();
    if (inspectorRemainsMounted) expect(inspectorProps.active.at(-1)).toBe(false);
  });

  it("keeps the Project on canonical Chat even when a legacy Board preference is restored", async () => {
    useProjectView.getState().setView("alpha", "board");
    render(
      <WorkTab route="project" projectSlug="alpha" active initialChatId="chat_alpha" initialChatView="conversation" />,
    );
    await screen.findByRole("button", { name: "Alpha" });
    expect(screen.getByText("Project center")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Board" })).toBeNull();
    expect(useProjectView.getState().viewFor("alpha")).toBe("chats");
  });

  it("keeps the Chat sidebar fixed while the inspector remains keyboard-resizable", async () => {
    render(<WorkTab route="chat" active initialChatId="chat_global" initialChatView="conversation" />);
    await showGlobalChatRow();

    const inspectorSeparator = screen.getByRole("separator", { name: "Resize Chat inspector" });
    expect(screen.queryByRole("separator", { name: "Resize Chat navigation" })).toBeNull();
    expect(screen.getByRole("navigation", { name: "Chat navigation" }).className).not.toContain("border-r-0");
    expect(inspectorSeparator.getAttribute("aria-valuemin")).toBe("240");
    expect(inspectorSeparator.getAttribute("aria-valuemax")).toBe("800");
    expect(inspectorSeparator.getAttribute("aria-valuenow")).toBe("400");
    expect(inspectorSeparator.querySelector("span")?.style.background).toBe("transparent");

    fireEvent.keyDown(inspectorSeparator, { key: "ArrowRight" });

    expect(screen.getByRole("separator", { name: "Resize Chat inspector" }).getAttribute("aria-valuenow")).toBe("384");
  });

  it("stops resizing the Chat inspector when an extreme pointer drag is cancelled", async () => {
    render(<WorkTab route="chat" active initialChatId="chat_global" initialChatView="conversation" />);
    await showGlobalChatRow();

    const inspectorSeparator = screen.getByRole("separator", { name: "Resize Chat inspector" });
    fireEvent.pointerDown(inspectorSeparator, { button: 0, clientX: 760, pointerId: 17 });
    fireEvent.pointerMove(window, { clientX: 700, pointerId: 17 });
    expect(screen.getByRole("separator", { name: "Resize Chat inspector" }).getAttribute("aria-valuenow")).toBe("700");

    fireEvent.pointerCancel(window, { pointerId: 17 });
    fireEvent.pointerMove(window, { clientX: -1_000, pointerId: 17 });

    expect(screen.getByRole("separator", { name: "Resize Chat inspector" }).getAttribute("aria-valuenow")).toBe("700");
  });

  it("keeps navigation visible while the inspector divider collapses past its minimum", async () => {
    render(<WorkTab route="chat" active initialChatId="chat_global" initialChatView="conversation" />);
    await showGlobalChatRow();

    expect(screen.queryByRole("separator", { name: "Resize Chat navigation" })).toBeNull();
    expect(screen.getByRole("navigation", { name: "Chat navigation" })).toBeTruthy();

    const inspectorSeparator = screen.getByRole("separator", { name: "Resize Chat inspector" });
    for (let step = 0; step < 20; step += 1) fireEvent.keyDown(inspectorSeparator, { key: "ArrowRight" });
    expect(screen.queryByRole("complementary", { name: "Chat inspector" })).toBeNull();
    expect(screen.getByRole("button", { name: "Show inspector" })).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Chat navigation" })).toBeTruthy();
  });

  it("widens beyond the default and clamps when the container shrinks without losing Chat", async () => {
    render(<WorkTab route="chat" active initialChatId="chat_global" initialChatView="conversation" />);
    await showGlobalChatRow();
    const divider = () => screen.getByRole("separator", { name: "Resize Chat inspector" });
    fireEvent.keyDown(divider(), { key: "ArrowLeft" });
    expect(divider().getAttribute("aria-valuenow")).toBe("416");
    for (let i = 0; i < 80; i += 1) fireEvent.keyDown(divider(), { key: "ArrowLeft" });
    expect(divider().getAttribute("aria-valuenow")).toBe("800");
    divider().focus();
    resizeWork(900);
    expect(Number(divider().getAttribute("aria-valuenow"))).toBeLessThanOrEqual(540);
    expect(screen.getByText("Chat center")).toBeTruthy();
  });

  it("makes the Files inspector available on a new Global Chat draft", async () => {
    render(<WorkTab route="chat" active initialChatView="draft" />);
    expect(await screen.findByRole("complementary", { name: "Chat inspector" })).toBeTruthy();
  });

  it("creates and selects a canonical Chat before starting a Terminal from New Chat", async () => {
    useTabs.getState().openTab({
      kind: "work",
      title: "Chat",
      workRoute: "chat",
      chatView: "draft",
      closable: false,
    });
    render(<WorkTab route="chat" active initialChatView="draft" />);
    await screen.findByRole("button", { name: "Create draft terminal" });

    fireEvent.click(screen.getByRole("button", { name: "Create draft terminal" }));

    await waitFor(() => expect(useConnection.getState().api?.post).toHaveBeenCalledWith(
      "/api/chats?readStateVersion=1&importSourceVersion=1",
      expect.objectContaining({ title: "New chat", clientRequestId: expect.stringMatching(/^req_/) }),
    ));
    await waitFor(() => expect(activeWorkTab()).toMatchObject({
      kind: "work",
      workRoute: "chat",
      chatId: "chat_draft_terminal",
      chatView: "draft",
    }));
  });

  it("opens a new Chat directly into its inspector at medium width without overlap", async () => {
    initialWorkWidth = 900;
    render(<WorkTab route="chat" active initialChatView="draft" />);
    await screen.findByText("Chat center");

    expect(screen.getByRole("complementary", { name: "Chat inspector" })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Chat navigation" })).toBeNull();
  });

  it("preserves closed inspector and visible navigation when an existing medium Work surface switches to New Chat", async () => {
    initialWorkWidth = 900;
    const view = render(<WorkTab route="projects" active />);
    await showGlobalChatRow();

    view.rerender(<WorkTab route="chat" active initialChatView="draft" />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Show inspector" })).toBeTruthy());
    expect(screen.getByRole("navigation", { name: "Chat navigation" })).toBeTruthy();
  });

  it("preserves a closed inspector when a medium Chat window is maximized", async () => {
    initialWorkWidth = 900;
    render(<WorkTab route="chat" active initialChatId="chat_global" initialChatView="conversation" />);
    await screen.findByRole("button", { name: "Show inspector" });

    resizeWork(1_400);

    expect(screen.getByRole("button", { name: "Show inspector" })).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Chat navigation" })).toBeTruthy();
  });

  it.each([640, 900, 1400])("keeps one Bot identity and inspector chrome when a visible %ipx Chat loses focus", async (width) => {
    initialWorkWidth = width;
    chatTabProps.contentClient = botContentClient(vi.fn(async () => saved.id));
    function HostedBot({ active }: { active: boolean }) {
      const [chrome, setChrome] = React.useState<SurfaceChromeSpec | null>(null);
      const host = React.useMemo(() => ({ setChrome }), []);
      return <SurfaceChromeContext.Provider value={host}><header>{chrome?.title}{chrome?.rightActions}
        <output data-testid="bot-inspector-width">{chrome?.rightPaneWidth}</output></header>
        <WorkTab route="chat" active={active} visible initialChatId="chat_global" initialChatView="conversation" /></SurfaceChromeContext.Provider>;
    }
    const view = render(<HostedBot active />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Details" }).closest("header")).toBeTruthy());
    const header = document.querySelector("header")!;
    const identityHost = header.querySelector("[data-slot='desktop-bot-header']");
    const identity = header.querySelector(".matrix-bot-identity-bar");
    if (screen.queryByRole("button", { name: "Show inspector" })) fireEvent.click(screen.getByRole("button", { name: "Show inspector" }));
    const inspectorWidth = screen.getByTestId("bot-inspector-width").textContent;

    for (const active of [false, true, false, true]) {
      view.rerender(<HostedBot active={active} />);
      expect(header.querySelector("[data-slot='desktop-bot-header']")).toBe(identityHost);
      expect(header.querySelector(".matrix-bot-identity-bar")).toBe(identity);
      expect(document.querySelectorAll(".matrix-bot-identity-bar")).toHaveLength(1);
      expect(within(header).getByRole("button", { name: "Details" })).toBeTruthy();
      expect(within(header).getByRole("button", { name: "Share", exact: true })).toBeTruthy();
      expect(within(header).getByRole("button", { name: "Hide inspector" })).toBeTruthy();
      expect(screen.getByTestId("bot-inspector-width").textContent).toBe(inspectorWidth);
      expect(screen.queryByRole("button", { name: "Rename Chat" })).toBeNull();
    }
  });

  it("keeps a background inspector visible without activating its native browser or terminal", async () => {
    function HostedChat({ active }: { active: boolean }) {
      const [chrome, setChrome] = React.useState<SurfaceChromeSpec | null>(null);
      const host = React.useMemo(() => ({ setChrome }), []);
      return <SurfaceChromeContext.Provider value={host}><header>{chrome?.title}{chrome?.rightActions}</header>
        <WorkTab route="chat" active={active} visible initialChatId="chat_global" initialChatView="conversation" />
      </SurfaceChromeContext.Provider>;
    }
    const view = render(<HostedChat active />);
    if (screen.queryByRole("button", { name: "Show inspector" })) fireEvent.click(screen.getByRole("button", { name: "Show inspector" }));
    const inspector = await screen.findByRole("complementary", { name: "Chat inspector" });
    expect(inspector.getAttribute("data-active")).toBe("true");

    view.rerender(<HostedChat active={false} />);
    expect(screen.getByRole("complementary", { name: "Chat inspector" })).toBe(inspector);
    expect(inspector.getAttribute("data-active")).toBe("false");
    expect(screen.getByRole("button", { name: "Hide inspector" })).toBeTruthy();

    view.rerender(<HostedChat active />);
    expect(screen.getByRole("complementary", { name: "Chat inspector" })).toBe(inspector);
    expect(inspector.getAttribute("data-active")).toBe("true");
  });

  // Fault (Figma 3b.2, D38): the Studio Chat header lacks the Files and Terminal icons, so neither is reachable from it.
  it("opens the inspector on Files or a new terminal from the hosted header, one request per click", async () => {
    function HostedChat() {
      const [chrome, setChrome] = React.useState<SurfaceChromeSpec | null>(null);
      const host = React.useMemo(() => ({ setChrome }), []);
      return <SurfaceChromeContext.Provider value={host}><header>{chrome?.rightActions}</header>
        <WorkTab route="chat" active visible initialChatId="chat_global" initialChatView="conversation" /></SurfaceChromeContext.Provider>;
    }
    const view = render(<HostedChat />);
    const header = view.container.querySelector("header")!;
    fireEvent.click(await within(header).findByRole("button", { name: "Files" }));
    await waitFor(() => expect(inspectorProps.showTabRequests.at(-1)).toMatchObject({ tab: "files" }));
    expect(inspectorProps.active.at(-1)).toBe(true);
    const first = inspectorProps.showTabRequests.at(-1);
    fireEvent.click(within(header).getByRole("button", { name: "New terminal" }));
    await waitFor(() => expect(inspectorProps.showTabRequests.at(-1)).toMatchObject({ tab: "new-terminal" }));
    expect(inspectorProps.showTabRequests.at(-1)).not.toBe(first);
  });

  // Fault (visual QA, Figma 3b.2): opening a hosted new chat draws a focus ring on the header's inspector button.
  it("does not move focus to the hosted inspector button when a new chat opens", async () => {
    function HostedDraft() {
      const [chrome, setChrome] = React.useState<SurfaceChromeSpec | null>(null);
      const host = React.useMemo(() => ({ setChrome }), []);
      return <SurfaceChromeContext.Provider value={host}><header>{chrome?.rightActions}</header>
        <WorkTab route="chat" active visible initialChatView="draft" /></SurfaceChromeContext.Provider>;
    }
    const view = render(<HostedDraft />);
    const header = view.container.querySelector("header")!;
    const toggle = await within(header).findByRole("button", { name: /inspector/i });
    await waitFor(() => expect(document.activeElement).not.toBe(toggle));
    expect(document.activeElement === document.body || !toggle.contains(document.activeElement)).toBe(true);
  });

  it("leaves foreground Escape and focus alone while a background medium Chat keeps its inspector", async () => {
    initialWorkWidth = 900;
    function HostedChat({ active }: { active: boolean }) {
      const [chrome, setChrome] = React.useState<SurfaceChromeSpec | null>(null);
      const host = React.useMemo(() => ({ setChrome }), []);
      return <><input aria-label="Foreground Settings field" />
        <SurfaceChromeContext.Provider value={host}><header>{chrome?.rightActions}</header>
          <WorkTab route="chat" active={active} visible initialChatId="chat_global" initialChatView="conversation" />
        </SurfaceChromeContext.Provider></>;
    }
    const view = render(<HostedChat active />);
    fireEvent.click(await screen.findByRole("button", { name: "Show inspector" }));
    view.rerender(<HostedChat active={false} />);
    const foreground = screen.getByRole("textbox", { name: "Foreground Settings field" });
    foreground.focus();
    fireEvent.keyDown(foreground, { key: "Escape" });
    expect(screen.getByRole("button", { name: "Hide inspector" })).toBeTruthy();
    expect(screen.getByRole("complementary", { name: "Chat inspector" })).toBeTruthy();
    expect(document.activeElement).toBe(foreground);

    view.rerender(<HostedChat active />);
    screen.getByRole("button", { name: "Inspector action" }).focus();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("complementary", { name: "Chat inspector" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show inspector" }));
  });

  it("recovers the same toolbar when its Bot query failed and content resolves identity after Retry", async () => {
    const api = useConnection.getState().api!;
    const original = api.get;
    api.get = vi.fn(async (path: string) => {
      if (path === "/api/chats/chat_global/bot") throw new Error("temporary toolbar lookup");
      return original(path);
    }) as typeof api.get;
    const directBot = vi.fn().mockRejectedValueOnce(new Error("temporary content lookup")).mockResolvedValue(saved.id);
    chatTabProps.contentClient = botContentClient(directBot);
    function HostedBot() {
      const [chrome, setChrome] = React.useState<SurfaceChromeSpec | null>(null);
      const host = React.useMemo(() => ({ setChrome }), []);
      return <SurfaceChromeContext.Provider value={host}><header data-testid="recovered-bot-toolbar">{chrome?.title}{chrome?.rightActions}</header>
        <WorkTab route="chat" active initialChatId="chat_global" initialChatTitle="Global chat" initialChatView="conversation" />
      </SurfaceChromeContext.Provider>;
    }
    render(<HostedBot />);
    const retry = await screen.findByRole("button", { name: "Retry", exact: true });
    expect(screen.queryByRole("button", { name: "Choose model and connection" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Choose bot agent and model" })).toBeNull();
    fireEvent.click(retry);
    await screen.findByRole("button", { name: "Choose bot agent and model" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Details" }).closest("header")).toBe(screen.getByTestId("recovered-bot-toolbar")));
    expect(screen.queryByRole("button", { name: "Rename Global chat" })).toBeNull();
    expect(document.querySelectorAll(".matrix-bot-identity-bar")).toHaveLength(1);
    expect(directBot).toHaveBeenCalledTimes(2);
    expect(api.get).not.toHaveBeenCalledWith("/api/chats/chat_global/bot");
  });

  it("rejects stale content identity reports after changing Chat or runtime authority", async () => {
    function HostedBot({ chatId }: { chatId: string }) {
      const [chrome, setChrome] = React.useState<SurfaceChromeSpec | null>(null);
      const host = React.useMemo(() => ({ setChrome }), []);
      return <SurfaceChromeContext.Provider value={host}><header>{chrome?.title}</header>
        <WorkTab route="chat" active initialChatId={chatId} initialChatTitle={`Title ${chatId}`} initialChatView="conversation" />
      </SurfaceChromeContext.Provider>;
    }
    const view = render(<HostedBot chatId="chat_global" />);
    await waitFor(() => expect(chatTabProps.bindingReporters.length).toBeGreaterThan(0));
    const firstChatReport = chatTabProps.bindingReporters.at(-1)!;
    const reportClient = {};
    act(() => firstChatReport({ chatId: "chat_global", client: reportClient, status: "bot", agentId: saved.id }));
    await waitFor(() => expect(document.querySelector("[data-slot='desktop-bot-header']")).toBeTruthy());
    view.rerender(<HostedBot chatId="chat_other" />);
    await waitFor(() => expect(document.querySelector("[data-slot='desktop-bot-header']")).toBeNull());
    act(() => firstChatReport({ chatId: "chat_global", client: reportClient, status: "bot", agentId: saved.id }));
    expect(document.querySelector("[data-slot='desktop-bot-header']")).toBeNull();
    const oldRuntimeReport = chatTabProps.bindingReporters.at(-1)!;
    act(() => useConnection.setState({ api: { ...useConnection.getState().api!, baseUrl: "https://preview.matrix.test" }, runtimeSlot: "preview", authGeneration: 2 }));
    await waitFor(() => expect(chatTabProps.bindingReporters.at(-1)).not.toBe(oldRuntimeReport));
    act(() => oldRuntimeReport({ chatId: "chat_other", client: reportClient, status: "bot", agentId: saved.id }));
    expect(document.querySelector("[data-slot='desktop-bot-header']")).toBeNull();
    const currentReport = chatTabProps.bindingReporters.at(-1)!;
    act(() => currentReport({ chatId: "chat_global", client: reportClient, status: "bot", agentId: saved.id }));
    expect(document.querySelector("[data-slot='desktop-bot-header']")).toBeNull();
    let releaseOld!: () => void;
    act(() => { releaseOld = currentReport({ chatId: "chat_other", client: reportClient, status: "bot", agentId: saved.id }); });
    act(() => currentReport({ chatId: "chat_other", client: reportClient, status: "bot", agentId: saved.id }));
    act(() => releaseOld());
    expect(document.querySelector("[data-slot='desktop-bot-header']")).toBeTruthy();
    act(() => currentReport({ chatId: "chat_other", client: {}, status: "ordinary", agentId: null }));
    expect(screen.getByRole("button", { name: "Rename Title chat_other" })).toBeTruthy();
  });

  it("releases the Bot toolbar identity when canonical content unmounts without changing Chat", async () => {
    chatTabProps.contentClient = botContentClient(vi.fn(async () => saved.id));
    function HostedBot() {
      const [chrome, setChrome] = React.useState<SurfaceChromeSpec | null>(null);
      const host = React.useMemo(() => ({ setChrome }), []);
      return <SurfaceChromeContext.Provider value={host}><header>{chrome?.title}</header>
        <WorkTab route="chat" active initialChatId="chat_global" initialChatTitle="Global chat" initialChatView="conversation" />
      </SurfaceChromeContext.Provider>;
    }
    const view = render(<HostedBot />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Details" }).closest("header")).toBeTruthy());
    chatTabProps.contentClient = null;
    view.rerender(<HostedBot />);
    await waitFor(() => expect(document.querySelector("[data-slot='desktop-bot-header']")).toBeNull());
    expect(screen.getByRole("button", { name: "Rename Global chat" })).toBeTruthy();
  });

  // Studio row menu Rename (Figma L10.1) opens the chat and asks its title for the editor.
  // Faults detected: Rename from the sidebar opens the chat but no editor, or edits another chat's title.
  it("starts the title editor when the row menu asked to rename this chat, and only this chat", async () => {
    function HostedWork({ chatId, title }: { chatId: string; title: string }) {
      const [chrome, setChrome] = React.useState<SurfaceChromeSpec | null>(null);
      const host = React.useMemo(() => ({ setChrome }), []);
      return <SurfaceChromeContext.Provider value={host}><header>{chrome?.title}</header>
        <WorkTab route="chat" active initialChatId={chatId} initialChatTitle={title} initialChatView="conversation" />
      </SurfaceChromeContext.Provider>;
    }
    requestChatAction("chat_other", "rename");
    const view = render(<HostedWork chatId="chat_global" title="Global chat" />);
    expect(await screen.findByRole("button", { name: "Rename Global chat" })).toBeTruthy();
    view.unmount();
    requestChatAction("chat_global", "rename");
    render(<HostedWork chatId="chat_global" title="Global chat" />);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Rename Global chat" })).toBeNull());
    expect(await screen.findByRole("textbox", { name: "Rename Global chat" })).toHaveProperty("value", "Global chat");
  });

  it("leaves the sidebar trigger to OSWindow while registering shared Chat chrome", async () => {
    function HostedWork() {
      const [chrome, setChrome] = React.useState<SurfaceChromeSpec | null>(null);
      const host = React.useMemo(() => ({ setChrome }), []);
      return (
        <SurfaceChromeContext.Provider value={host}>
          <header>
            {chrome?.leftActions}
            <span>{chrome?.title}</span>
            {chrome?.rightActions}
            <output data-testid="left-pane-width">{chrome?.leftPaneWidth}</output>
            <output data-testid="right-pane-width">{chrome?.rightPaneWidth}</output>
          </header>
          <main data-testid="hosted-chat-main">
            <WorkTab
              route="chat"
              active
              initialChatId="chat_global"
              initialChatTitle="Global chat"
              initialChatView="conversation"
            />
          </main>
        </SurfaceChromeContext.Provider>
      );
    }

    render(<HostedWork />);
    await screen.findByText("Chat center");

    const chromeTitle = screen.getByRole("button", { name: "Rename Global chat" });
    expect(chromeTitle).toBeTruthy();
    const hostedMainElement = screen.getByTestId("hosted-chat-main");
    const hostedMain = within(hostedMainElement);
    expect(hostedMain.queryByRole("heading", { name: "Global chat" })).toBeNull();
    expect(hostedMain.queryByRole("button", { name: "Toggle Chat sidebar" })).toBeNull();
    expect(hostedMainElement.querySelector("[data-chat-header-reserved=true]")).toBeTruthy();
    expect(screen.getByTestId("left-pane-width").textContent).toBe("240");
    expect(screen.getByTestId("right-pane-width").textContent).toBe("400");
    expect(within(screen.getByTestId("hosted-chat-main")).queryByRole("navigation", { name: "Chat navigation" })).toBeNull();
    const hideInspector = screen.getByRole("button", { name: "Hide inspector" });
    expect(within(chromeTitle.closest("header")!).queryByRole("button", { name: /Chat navigation/ })).toBeNull();
    expect(within(chromeTitle.closest("header")!).getByRole("button", { name: "Share", exact: true })).toBeTruthy();
    expect(hostedMain.queryByRole("button", { name: "Share", exact: true })).toBeNull();
    expect(hideInspector.className).toContain("size-7");
    expect(hideInspector.className).toContain("rounded-md");
    expect(hideInspector.className).toContain("pointer-events-auto");
    expect(hideInspector.className).toContain("hover:bg-[var(--bg-hover)]");
    expect(hideInspector.style.color).toBe("var(--text-secondary)");
    expect(hideInspector.style.border).toBe("");
    expect(hideInspector.querySelector("svg")?.getAttribute("width")).toBe("15");
    expect(screen.queryByRole("navigation", { name: "Chat navigation" })).toBeNull();
    expect(hideInspector).toBeTruthy();

    fireEvent.click(hideInspector);
    expect(screen.getByRole("button", { name: "Show inspector" })).toBeTruthy();

    // Below the combined 360px chat and 240px inspector minimum widths, the
    // exclusive inspector must begin below the still-interactive window toolbar.
    resizeWork(599);
    fireEvent.click(screen.getByRole("button", { name: "Show inspector" }));
    const narrowInspector = screen.getByRole("complementary", { name: "Chat inspector" }).parentElement!;
    expect(narrowInspector.style.top).toBe("48px");
    expect(screen.getByRole("button", { name: "Rename Global chat" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hide inspector" }));
    expect(screen.queryByRole("complementary", { name: "Chat inspector" })).toBeNull();
  });

  it("renames the active Chat and shows the next Chat title when switching", async () => {
    function HostedWork({ chatId = "chat_global", title = "Global chat" }: { chatId?: string; title?: string }) {
      const [chrome, setChrome] = React.useState<SurfaceChromeSpec | null>(null);
      const host = React.useMemo(() => ({ setChrome }), []);
      return (
        <SurfaceChromeContext.Provider value={host}>
          <header>{chrome?.title}</header>
          <WorkTab
            tabId="work-chat"
            route="chat"
            active
            initialChatId={chatId}
            initialChatTitle={title}
            initialChatView="conversation"
          />
        </SurfaceChromeContext.Provider>
      );
    }

    const { rerender } = render(<HostedWork />);
    const trigger = await screen.findByRole("button", { name: "Rename Global chat" });
    fireEvent.click(trigger);
    const input = screen.getByRole("textbox", { name: "Rename Global chat" });
    expect(input.className).toContain("pointer-events-auto");
    (input as HTMLInputElement).setSelectionRange(4, 4);
    fireEvent.click(input);
    expect((input as HTMLInputElement).selectionStart).toBe(4);
    expect(screen.getByRole("textbox", { name: "Rename Global chat" })).toBe(input);
    fireEvent.change(input, { target: { value: "Release plan" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(useConnection.getState().api?.patch).toHaveBeenCalledWith(
      "/api/chats/chat_global/title?readStateVersion=1&importSourceVersion=1",
      { expectedTitleVersion: 0, title: "Release plan" },
    ));
    expect(await screen.findByRole("button", { name: "Rename Release plan" })).toBeTruthy();

    rerender(<HostedWork chatId="chat_next" title="Project setup" />);
    expect(screen.getByRole("button", { name: "Rename Project setup" })).toBeTruthy();
  });

  it("cancels a header rename with Escape without dismissing the medium inspector", async () => {
    initialWorkWidth = 900;
    function HostedWork() {
      const [chrome, setChrome] = React.useState<SurfaceChromeSpec | null>(null);
      const host = React.useMemo(() => ({ setChrome }), []);
      return (
        <SurfaceChromeContext.Provider value={host}>
          <header>{chrome?.title}{chrome?.rightActions}</header>
          <WorkTab
            tabId="work-chat"
            route="chat"
            active
            initialChatId="chat_global"
            initialChatTitle="Global chat"
            initialChatView="conversation"
          />
        </SurfaceChromeContext.Provider>
      );
    }

    render(<HostedWork />);
    fireEvent.click(await screen.findByRole("button", { name: "Show inspector" }));
    expect(screen.getByRole("complementary", { name: "Chat inspector" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Rename Global chat" }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Rename Global chat" }), { key: "Escape" });

    expect(screen.getByRole("button", { name: "Rename Global chat" })).toBeTruthy();
    expect(screen.getByRole("complementary", { name: "Chat inspector" })).toBeTruthy();
  });

  it("keeps the hosted chat beside its inspector while both minimum widths fit", async () => {
    initialWorkWidth = 900;
    function HostedWork() {
      const [chrome, setChrome] = React.useState<SurfaceChromeSpec | null>(null);
      const host = React.useMemo(() => ({ setChrome }), []);
      return (
        <SurfaceChromeContext.Provider value={host}>
          <header>{chrome?.rightActions}</header>
          <output data-testid="stable-hosted-width">{chrome?.leftPaneWidth}</output>
          <WorkTab route="chat" active initialChatId="chat_global" initialChatView="conversation" />
        </SurfaceChromeContext.Provider>
      );
    }

    render(<HostedWork />);
    await screen.findByText("Chat center");
    expect(screen.getByTestId("stable-hosted-width").textContent).toBe("240");

    // A 960px window already gives this hosted main pane 720px after its sidebar.
    resizeWork(720);
    await waitFor(() => expect(document.querySelector('[data-layout="medium"]')).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Show inspector" }));
    expect(screen.getByRole("separator", { name: "Resize Chat inspector" }).getAttribute("aria-valuenow")).toBe("360");
    expect(screen.getByRole("main").getAttribute("aria-hidden")).toBeNull();

    resizeWork(599);

    await waitFor(() => expect(document.querySelector('[data-layout="narrow"]')).toBeTruthy());

    resizeWork(600);

    await waitFor(() => expect(document.querySelector('[data-layout="medium"]')).toBeTruthy());
    expect(screen.getByRole("separator", { name: "Resize Chat inspector" }).getAttribute("aria-valuenow")).toBe("240");
  });

  it("keeps a new Chat title empty while reserving the shared inspector header row", async () => {
    function HostedDraft() {
      const [chrome, setChrome] = React.useState<SurfaceChromeSpec | null>(null);
      const host = React.useMemo(() => ({ setChrome }), []);
      return (
        <SurfaceChromeContext.Provider value={host}>
          <header data-testid="draft-chrome">{chrome?.title}</header>
          <WorkTab route="chat" active initialChatView="draft" />
        </SurfaceChromeContext.Provider>
      );
    }

    render(<HostedDraft />);
    await screen.findByText("Chat center");

    expect(screen.getByTestId("draft-chrome").textContent).toBe("");
    expect(document.querySelector("[data-chat-header-reserved=true]")).toBeTruthy();
  });

  it("returns a stale narrow inspector to Chat when Work becomes inactive", async () => {
    const view = render(
      <WorkTab route="chat" active initialChatId="chat_global" initialChatView="conversation" />,
    );
    await showGlobalChatRow();
    resizeWork(640);
    fireEvent.click(screen.getByRole("button", { name: "Show inspector" }));

    view.rerender(
      <WorkTab route="chat" active={false} initialChatId="chat_global" initialChatView="conversation" />,
    );

    expect(screen.getByRole("main").getAttribute("aria-hidden")).toBeNull();
    expect(inspectorProps.active.at(-1)).toBe(false);
  });

  it("moves focus into Chat after every narrow rail action that hides navigation", async () => {
    render(<WorkTab route="chat" active initialChatId="chat_global" initialChatView="conversation" />);
    await showGlobalChatRow();
    resizeWork(640);

    fireEvent.click(screen.getByRole("button", { name: "Show Chat navigation" }));
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show Chat navigation" })));

    fireEvent.click(screen.getByRole("button", { name: "Show Chat navigation" }));
    fireEvent.click(screen.getByRole("button", { name: "Expand Alpha chats" }));
    fireEvent.click(screen.getByRole("button", { name: "New chat in Alpha" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show Chat navigation" })));

    fireEvent.click(screen.getByRole("button", { name: "Show Chat navigation" }));
    fireEvent.click(screen.getByRole("button", { name: "Global chat" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show Chat navigation" })));
  });

  it("returns to the middle Chat when an open inspector enters the narrow breakpoint", async () => {
    render(<WorkTab route="chat" active initialChatId="chat_global" initialChatView="conversation" />);
    await showGlobalChatRow();
    const inspectorAction = screen.getByRole("button", { name: "Inspector action" });
    inspectorAction.focus();

    resizeWork(900);
    expect(screen.getByRole("button", { name: "Hide inspector" }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.queryByRole("navigation", { name: "Chat navigation" })).toBeNull();
    expect(document.activeElement).toBe(inspectorAction);

    resizeWork(640);
    expect(screen.queryByRole("complementary", { name: "Chat inspector" })).toBeNull();
    expect(screen.getByRole("main")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show inspector" }));

    resizeWork(900);
    expect(screen.getByRole("button", { name: "Hide inspector" }).getAttribute("aria-expanded")).toBe("true");
  });

  it.each([900, 0])("fails closed before the first ResizeObserver callback at %ipx", async (width) => {
    initialWorkWidth = width;
    render(<WorkTab route="chat" active initialChatId="chat_global" initialChatView="conversation" />);
    await screen.findByText("Chat center");

    expect(screen.getByRole("button", { name: "Show inspector" })).toBeTruthy();
    expect(inspectorProps.active.every((value) => value === false)).toBe(true);
    expect(screen.queryByRole("complementary", { name: "Chat inspector" })).toBeNull();
  });

  it("dismisses the medium inspector with its stable toggle and Escape without an overlay backdrop", async () => {
    render(<WorkTab route="chat" active initialChatId="chat_global" initialChatView="conversation" />);
    await showGlobalChatRow();
    resizeWork(900);

    const showTools = screen.getByRole("button", { name: "Show inspector" });
    fireEvent.click(showTools);
    const hideTools = screen.getByRole("button", { name: "Hide inspector" });
    expect(hideTools.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(hideTools);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show inspector" })));

    fireEvent.click(screen.getByRole("button", { name: "Show inspector" }));
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show inspector" })));
    expect(inspectorProps.active.at(-1)).toBe(false);
  });

  it("shows one labeled pane at a time in narrow Work without losing the selected Chat", async () => {
    render(
      <WorkTab
        route="chat"
        active
        initialChatId="chat_global"
        initialChatView="conversation"
      />,
    );
    await showGlobalChatRow();

    resizeWork(640);

    expect(screen.getByText("Chat center")).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Chat navigation" })).toBeNull();
    const showNavigation = screen.getByRole("button", { name: "Show Chat navigation" });
    expect(showNavigation.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(showNavigation);

    const backToChat = screen.getByRole("button", { name: "Back to chat" });
    expect(document.activeElement).toBe(backToChat);
    expect(screen.getByRole("navigation", { name: "Chat navigation" })).toBeTruthy();
    expect(screen.queryByRole("main")).toBeNull();

    fireEvent.click(backToChat);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show Chat navigation" })));
    fireEvent.click(screen.getByRole("button", { name: "Show Chat navigation" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Back to chat" }));

    fireEvent.click(screen.getByRole("button", { name: "Global chat" }));

    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show Chat navigation" })));
    expect(screen.getByText("Chat center")).toBeTruthy();
    expect(activeWorkTab()).toMatchObject({ chatId: "chat_global", chatView: "conversation" });

    fireEvent.click(screen.getByRole("button", { name: "Show inspector" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Back to chat" }));
    expect(screen.getByRole("complementary", { name: "Chat inspector" }).getAttribute("data-active")).toBe("true");
    expect(screen.queryByRole("main")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));

    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show inspector" })));
    expect(screen.getByText("Chat center")).toBeTruthy();
    expect(inspectorProps.active.at(-1)).toBe(false);
  });
  it("reserves hosted toolbar space for Agents and Schedules without offsetting the inspector", async () => {
    const tab = { id: "hosted-agent-spacing", kind: "work" as const, title: "Chat", workRoute: "chat" as const, closable: false };
    function Hosted() {
      const [chrome, setChrome] = React.useState<SurfaceChromeSpec | null>(null);
      const host = React.useMemo(() => ({ setChrome }), []);
      return <WorkSurfaceRuntimeProvider active><HostedWorkSidebar tab={tab} active/>
        <SurfaceChromeContext.Provider value={host}><header>{chrome?.title}{chrome?.rightActions}</header>
          <WorkTab route="chat" active visible initialChatId="chat_global" initialChatView="conversation"/>
        </SurfaceChromeContext.Provider></WorkSurfaceRuntimeProvider>;
    }
    const view = render(<Hosted/>);
    const root = view.container.querySelector<HTMLElement>("[data-chat-header-reserved]")!;
    expect(root.style.paddingTop).toBe("");
    for (const name of ["Agents", "Schedules"]) {
      fireEvent.click(await screen.findByRole("button", { name, exact: true }));
      // The Studio subheader is 40px (Figma 3b.2/4.2); the hosted panel starts right below it.
      await waitFor(() => expect(root.style.paddingTop).toBe("2.5rem"));
    }
    fireEvent.click(screen.getByRole("button", { name: "Close schedules" }));
    await waitFor(() => expect(root.style.paddingTop).toBe(""));
  });
});

it("keeps narrow archive navigation available when the page has no inspector", () => {
 expect(effectiveNarrowPane({layout:"narrow",navigationOpen:true,inspectorOpen:false,narrowPane:"rail",narrowPaneRouteKey:"archive"},"archive",false)).toBe("rail");


});
