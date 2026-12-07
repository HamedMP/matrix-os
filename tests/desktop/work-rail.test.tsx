// @vitest-environment jsdom

import React, { type ComponentProps, type ComponentType } from "react";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { CanonicalChatRecord } from "@matrix-os/contracts";
import type {
  CanonicalChatClient,
  CanonicalChatEventSource,
  CanonicalChatInvalidation,
} from "@desktop/renderer/src/lib/canonical-chat-client";
import { renderRailFixture as render } from "./work-rail-client-fixture";
import { clientFixture as agentClientFixture } from "./chat-agents-fixture";
import { WorkRail } from "@desktop/renderer/src/features/work/WorkRail";
import { ChatAgentsWorkspace, ChatAgentsContent, subscribeCollaborationDiscoveryChanged } from "@matrix-os/ui";
import { WorkArchiveProvider, WorkArchiveOutlet } from "@desktop/renderer/src/features/work/WorkSurfaceRuntime";
import { CHAT_NAVIGATION_EVENT_COALESCE_MS } from "../../packages/ui/src/chat-navigation/use-chat-navigation";
import { PinOffIcon } from "lucide-react";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import type { Project } from "@desktop/renderer/src/stores/board";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

function record(
  id: string,
  title: string,
  options: {
    pinned?: boolean;
    projectId?: string;
    updatedAt: string;
    attention?: "none" | "approval_required" | "input_required" | "failed";
    activeRunStatus?: "accepted" | "running" | "waiting_for_approval" | "waiting_for_input";
    unacknowledged?: boolean;
  },
): CanonicalChatRecord {
  return {
    chat: {
      id,
      ownerScope: { type: "personal", ownerId: "owner_test" },
      title,
      lifecycle: "active",
      attention: options.attention ?? "none",
      revision: 1,
      messageCount: 1,
      userState: { readThroughSeq: 0, pinned: options.pinned ?? false, muted: false },
      createdAt: options.updatedAt,
      updatedAt: options.updatedAt,
    },
    ...(options.projectId ? { projectId: options.projectId } : {}),
    ...(options.activeRunStatus ? {
      activeRun: {
        runId: `run_${id}`,
        turnId: `cturn_${id}`,
        status: options.activeRunStatus,
      },
    } : {}),
    ...(options.unacknowledged === undefined ? {} : {
      latestSuccessfulCompletion: {
        runId: `run_completed_${id}`,
        completedAt: "2026-08-28T12:01:00.000Z",
        unacknowledged: options.unacknowledged,
      },
    }),
  } as CanonicalChatRecord;
}

const alpha: Project = { id: "project_alpha_id", slug: "alpha", name: "Alpha", kind: "folder" };
const beta: Project = { id: "project_beta_id", slug: "beta", name: "Beta", kind: "scratch" };
const pinned = record("chat_pinned", "Pinned global", { pinned: true, updatedAt: "2026-08-28T12:00:00.000Z" });
const projectChat = record("chat_alpha", "Alpha chat", { projectId: "project_alpha_id", updatedAt: "2026-08-28T11:00:00.000Z" });
const recent = record("chat_recent", "Recent global", { updatedAt: "2026-08-28T10:00:00.000Z" });
const chatRowIn = (name: string, placement: string) => screen.queryAllByRole("button", { name })
  .find(button => button.closest("[data-placement]")?.getAttribute("data-placement") === placement);

function setup(withInspector = false) {
  const records = [pinned, projectChat, recent];
  const client = {
    list: vi.fn(async () => ({ items: records })),
    search: vi.fn(async (query: string) => ({ items: records.filter(item => item.chat.title.toLowerCase().includes(query.toLowerCase())) })),
    delete: vi.fn(async (chatId: string) => ({
      chatId,
      deletedAt: "2026-08-28T13:00:00.000Z",
    })),
    updateUserState: vi.fn(async (chatId: string, input: { pinned: boolean }) => {
      const current = records.find((candidate) => candidate.chat.id === chatId)!;
      return {
        ...current,
        chat: {
          ...current.chat,
          userState: { readThroughSeq: 0, muted: false, pinned: input.pinned },
        },
      };
    }),
    updateTitle: vi.fn(async (chatId: string, input: { title: string }) => {
      const current = records.find((candidate) => candidate.chat.id === chatId)!;
      return {
        ...current,
        chat: { ...current.chat, title: input.title, revision: current.chat.revision + 1 },
      };
    }),
  } as unknown as CanonicalChatClient;
  const actions = {
    onNewGlobalChat: vi.fn(),
    onCreateProject: vi.fn(),
    onNewProjectChat: vi.fn(),
    onSelectProject: vi.fn(),
    onSelectChat: vi.fn(),
    onCollapse: vi.fn(),
  };
  const rail = <WorkRail client={client} projects={[alpha]} active {...actions} />;
  render(withInspector ? <div data-surface-mode="maximized">{rail}<aside aria-label="Chat inspector"/></div> : rail);
  return { client, actions };
}

function eventHarness() {
  const listeners = new Set<(event: CanonicalChatInvalidation) => void>();
  const eventSource: Pick<CanonicalChatEventSource, "subscribe"> = {
    subscribe(listener) {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
  };
  return {
    eventSource,
    emit(event: CanonicalChatInvalidation) { for (const listener of listeners) listener(event); },
  };
}

function chatChanged(
  chatId: string,
  cursor: number,
  eventType: Extract<CanonicalChatInvalidation, { type: "chat.changed" }>["eventType"] = "chat.updated",
): CanonicalChatInvalidation {
  return { type: "chat.changed", chatId, cursor, revision: cursor, eventType };
}

function renderRail(client: CanonicalChatClient, eventSource?: Pick<CanonicalChatEventSource, "subscribe">) {
  const EventAwareWorkRail = WorkRail as ComponentType<
    ComponentProps<typeof WorkRail> & { eventSource?: Pick<CanonicalChatEventSource, "subscribe"> }
  >;
  render(<EventAwareWorkRail client={client} eventSource={eventSource} projects={[]} active
    onNewGlobalChat={vi.fn()} onCreateProject={vi.fn()} onNewProjectChat={vi.fn()}
    onSelectChat={vi.fn()} onCollapse={vi.fn()} />);
}

// Existing list/action tests explicitly use an expanded Done preference. Fresh
// installation defaults and owner/Computer isolation have separate regressions.
const initialConnection = useConnection.getState();
beforeEach(() => {
  useConnection.setState({ status: "signed-in", userId: "rail-fixture", platformHost: "https://platform.test", runtimeSlot: "primary", organizationStatus: "none", organizationId: null });
  localStorage.setItem('matrix-chat-rail-disclosure:["https://platform.test","rail-fixture","primary"]', '{"done":true}');
});
afterEach(() => {
  localStorage.clear();
  useConnection.setState(initialConnection);
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("WorkRail", () => {
  it.each(["missing", "unavailable"])("keeps all older-Gateway fallback chats reachable with independent paging when navigation pages are %s", async availability => {
    const done = Array.from({ length: 37 }, (_, index) => record(`chat_legacy_done_${index}`, `Legacy done ${index}`, { updatedAt: "2026-08-28T10:00:00.000Z" }));
    const working = Array.from({ length: 13 }, (_, index) => record(`chat_legacy_working_${index}`, `Legacy working ${index}`, { updatedAt: "2026-08-28T10:00:00.000Z", activeRunStatus: "running" }));
    const client = {
      list: vi.fn(async () => ({ items: [...done, ...working] })),
      ...(availability === "unavailable" ? { navigationPage: vi.fn(async () => { throw new Error("Synthetic older Gateway endpoint unavailable"); }) } : {}),
    } as unknown as CanonicalChatClient;
    renderRail(client);
    await screen.findByRole("button", { name: "Legacy done 0", exact: true });
    const doneSection = screen.getByRole("button", { name: "Done", exact: true }).closest("section")!;
    const workingSection = screen.getByRole("button", { name: "Working", exact: true }).closest("section")!;
    expect(within(doneSection).getAllByRole("button", { name: /^Legacy done / })).toHaveLength(10);
    const more = within(doneSection).getByRole("button", { name: "Show more Done chats" }) as HTMLButtonElement;
    await waitFor(() => expect(more.disabled).toBe(false));
    fireEvent.click(more);
    expect(within(doneSection).getAllByRole("button", { name: /^Legacy done / })).toHaveLength(30);
    expect(within(workingSection).getAllByRole("button", { name: /^Legacy working / })).toHaveLength(10);
    fireEvent.click(within(doneSection).getByRole("button", { name: "Show more Done chats" }));
    expect(within(doneSection).getAllByRole("button", { name: /^Legacy done / })).toHaveLength(37);
    expect(within(doneSection).queryByRole("button", { name: "Show more Done chats" })).toBeNull();
    fireEvent.click(within(workingSection).getByRole("button", { name: "Show more Working chats" }));
    expect(within(workingSection).getAllByRole("button", { name: /^Legacy working / })).toHaveLength(13);
    expect(within(doneSection).getAllByRole("button", { name: /^Legacy done / })).toHaveLength(37);
  });

  it("displays ordinary Chats as one identity cohort despite out-of-order results and rerenders", async () => {
    const slow=record("chat_slow", "Slow fixture", {updatedAt:"2026-08-28T09:00:00.000Z"});
    let finish!: (value:string|null)=>void;
    const client={list:vi.fn(async()=>({items:[recent,slow]})),agents:{
      list:vi.fn(async()=>({enabled:true,agents:[]})),
      bots:{directChat:vi.fn(async()=>null),directBot:vi.fn(id=>id===slow.chat.id?new Promise<string|null>(resolve=>{finish=resolve}):Promise.resolve(null)),interactions:vi.fn(async()=>[])},
    }} as unknown as CanonicalChatClient;
    const actions={onNewGlobalChat:vi.fn(),onCreateProject:vi.fn(),onNewProjectChat:vi.fn(),onSelectChat:vi.fn(),onCollapse:vi.fn()};
    const {rerender,container}=render(<WorkRail client={client} projects={[]} active {...actions}/>);
    await waitFor(()=>expect(finish).toBeTypeOf("function"));
    await act(async()=>{await Promise.resolve();});
    rerender(<WorkRail client={client} projects={[]} active {...actions}/>);
    expect(container.querySelectorAll(".work-rail-chat")).toHaveLength(0);
    await act(async()=>finish(null));
    await waitFor(()=>expect(container.querySelectorAll(".work-rail-chat")).toHaveLength(2));
    expect(screen.getByRole("button",{name:"Recent global"})).toBeTruthy();
    expect(screen.getByRole("button",{name:"Slow fixture"})).toBeTruthy();
  });

  it("refreshes shared project discovery immediately after a canonical Chat is created", async () => {
    const events = eventHarness();
    const client = { list: vi.fn(async () => ({ items: [] })) } as unknown as CanonicalChatClient;
    const changed = vi.fn();
    const unsubscribe = subscribeCollaborationDiscoveryChanged(changed);
    try {
      renderRail(client, events.eventSource);
      await waitFor(() => expect(client.list).toHaveBeenCalled());

      act(() => events.emit(chatChanged("chat_new_project", 1, "chat.created")));

      await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    } finally {
      unsubscribe();
    }
  });
  it("projects Bot approvals only as Needs you reminders and clears resolved reminders on refresh", async () => {
    const bot = record("chat_bot", "Bot transcript", { pinned: true, projectId: "alpha", updatedAt: "2026-10-02T12:00:00Z" });
    let approvalPending = true;
    const events = eventHarness();
    const client = {
      list: vi.fn(async () => ({ items: [bot, recent] })),
      agents: {
        list: vi.fn(async () => ({ enabled: true, agents: [{ id: "bot_research00", name: "Research bot", recipeRef: { id: "research", revision: 1 } }] })),
        bots: {
          directChat: vi.fn(async () => bot.chat.id),
          directBot: vi.fn(async () => null),
          interactions: vi.fn(async () => approvalPending ? [{ kind: "approval", status: "pending", expiresAt: "2099-01-01T00:00:00.000Z" }] : []),
        },
      },
    } as unknown as CanonicalChatClient;
    const onOpenBotChat = vi.fn();
    render(<ChatAgentsWorkspace><WorkRail client={client} eventSource={events.eventSource} projects={[alpha]} active onNewGlobalChat={vi.fn()} onCreateProject={vi.fn()} onNewProjectChat={vi.fn()} onSelectChat={vi.fn()} onCollapse={vi.fn()} onOpenBotChat={onOpenBotChat} /></ChatAgentsWorkspace>);
    const reminder = await screen.findByRole("button", { name: "Review Research bot approval" });
    const needsYou = screen.getByRole("button", { name: "Needs you" }).closest("section")!;
    expect(needsYou.contains(reminder)).toBe(true);
    await screen.findByRole("button", { name: "Chat with Research bot" });
    const orderedLabels = [...screen.getByRole("navigation").querySelectorAll("button")]
      .map(button => button.getAttribute("aria-label") ?? button.textContent?.trim())
      .filter(label => ["New chat", "Search chats", "Agents", "Pinned", "Projects", "Needs you", "Working", "Done", "Archived"].includes(label ?? ""));
    expect(orderedLabels).toEqual(["New chat", "Search chats", "Agents", "Projects", "Needs you", "Working", "Done", "Archived"]);
    fireEvent.click(screen.getByRole("button", { name: "Collapse agents" }));
    expect(screen.queryByRole("button", { name: "Chat with Research bot" })).toBeNull();
    expect(screen.getByRole("button", { name: "Review Research bot approval" })).toBeTruthy();

    expect(screen.queryByRole("button", { name: "Bot transcript" })).toBeNull();
    fireEvent.click(reminder);
    expect(onOpenBotChat).toHaveBeenCalledWith("chat_bot");
    fireEvent.click(screen.getByRole("button", { name: "Expand Alpha chats" }));
    expect(screen.queryByRole("button", { name: "Bot transcript" })).toBeNull();
    approvalPending = false;
    act(() => events.emit(chatChanged("chat_bot", 2)));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Review Research bot approval" })).toBeNull());
    expect(screen.queryByRole("button", { name: "Bot transcript" })).toBeNull();
    expect(await screen.findByRole("button", { name: "Recent global" })).toBeTruthy();
  });

  it("keeps Project disclosure independent from selecting the Project", async () => {
    const { actions } = setup();
    fireEvent.click(await screen.findByRole("button", { name: "Expand Alpha chats" }));
    expect(chatRowIn("Alpha chat", "project")).toBeTruthy();
    expect(chatRowIn("Alpha chat", "recent")).toBeTruthy();
    expect(actions.onSelectProject).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Collapse Alpha chats" }));
    expect(chatRowIn("Alpha chat", "project")).toBeUndefined();
    expect(chatRowIn("Alpha chat", "recent")).toBeTruthy();
  });

  it("focuses the sidebar on a selected Project until the owner goes back", async () => {
    const { actions } = setup();
    await screen.findByRole("button", { name: "Recent global" });
    fireEvent.click(screen.getByRole("button", { name: "Alpha" }));
    expect(actions.onSelectProject).toHaveBeenCalledWith(alpha);

    expect(screen.getByRole("heading", { name: "Alpha" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Alpha chat" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Recent global" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Pinned global" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Create project" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Back to all chats" }));
    expect(screen.getByRole("button", { name: "Recent global" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Alpha" })).toBeNull();
    expect(chatRowIn("Alpha chat", "recent")).toBeTruthy();
  });

  it("focuses the Project opened from search, and leaves focus for a Chat found elsewhere", async () => {
    const client = { list: vi.fn(async () => ({ items: [pinned, projectChat, recent] })) } as unknown as CanonicalChatClient;
    const onSelectProject = vi.fn();
    const onSelectChat = vi.fn();
    render(<WorkRail client={client} projects={[alpha, beta]} active onNewGlobalChat={vi.fn()} onCreateProject={vi.fn()}
      onNewProjectChat={vi.fn()} onSelectProject={onSelectProject} onSelectChat={onSelectChat} onCollapse={vi.fn()} />);
    await screen.findByRole("button", { name: "Recent global" });
    fireEvent.click(screen.getByRole("button", { name: "Alpha" }));
    expect(screen.getByRole("heading", { name: "Alpha" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Search chats" }));
    fireEvent.click(await screen.findByRole("option", { name: "Beta, Project" }));
    expect(onSelectProject).toHaveBeenLastCalledWith(beta);
    expect(screen.getByRole("heading", { name: "Beta" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Search chats" }));
    fireEvent.click(await screen.findByRole("option", { name: /^Recent global,/ }));
    expect(screen.queryByRole("heading", { name: "Beta" })).toBeNull();
    expect(screen.getByRole("button", { name: "Recent global" })).toBeTruthy();
  });

  it("keeps New chat and Search outside the scrollable list", async () => {
    setup();
    await screen.findByRole("button", { name: "Recent global" });
    const scroller = screen.getByTestId("work-rail-scroll");
    expect(scroller.contains(screen.getByRole("button", { name: "New chat" }))).toBe(false);
    expect(scroller.contains(screen.getByRole("button", { name: "Search chats" }))).toBe(false);
    const labels = [...scroller.querySelectorAll('[data-slot="chat-sidebar-section-heading"] button')].map(button => button.getAttribute("aria-label"));
    expect(labels.filter(label => label !== "Create project")).toEqual(["Pinned", "Projects", "Needs you", "Working", "Done", "Archived"]);
  });

  it("moves projects between Projects and Pinned when pin state changes", async () => {
    const client = { list: vi.fn(async () => ({ items: [] })) } as unknown as CanonicalChatClient;
    const actions = {
      onNewGlobalChat: vi.fn(), onCreateProject: vi.fn(), onNewProjectChat: vi.fn(),
      onSelectChat: vi.fn(), onCollapse: vi.fn(),
    };
    const { rerender } = render(<WorkRail client={client} projects={[alpha, beta]} active {...actions} />);

    await waitFor(() => expect(client.list).toHaveBeenCalled());
    let pinnedSection = screen.queryByRole("button", { name: "Pinned" })?.closest("section");
    let projectsSection = screen.getByRole("button", { name: "Projects" }).closest("section");
    expect(pinnedSection).toBeUndefined();
    expect(projectsSection).toBeTruthy();
    expect(pinnedSection).toBeUndefined();
    expect(within(projectsSection!).getByRole("button", { name: "Alpha" })).toBeTruthy();

    rerender(<WorkRail client={client} projects={[{ ...alpha, pinned: true }, beta]} active {...actions} />);
    pinnedSection = screen.getByRole("button", { name: "Pinned" }).closest("section");
    projectsSection = screen.getByRole("button", { name: "Projects" }).closest("section");
    expect(within(pinnedSection!).getByRole("button", { name: "Alpha" })).toBeTruthy();
    expect(within(pinnedSection!).queryByLabelText("Pinned project")).toBeNull();
    expect(within(pinnedSection!).queryByRole("button", { name: "Beta" })).toBeNull();
    expect(within(projectsSection!).getByRole("button", { name: "Beta" })).toBeTruthy();
    expect(within(projectsSection!).queryByRole("button", { name: "Alpha" })).toBeNull();

    rerender(<WorkRail client={client} projects={[alpha, beta]} active {...actions} />);
    pinnedSection = screen.queryByRole("button", { name: "Pinned" })?.closest("section");
    projectsSection = screen.getByRole("button", { name: "Projects" }).closest("section");
    expect(pinnedSection).toBeUndefined();
    expect(within(projectsSection!).getByRole("button", { name: "Alpha" })).toBeTruthy();
  });

  it("applies a direct canonical projection without waiting for a stream refresh", async () => {
    const client = { list: vi.fn(async () => ({ items: [recent] })) } as unknown as CanonicalChatClient;
    const actions = {
      onNewGlobalChat: vi.fn(), onCreateProject: vi.fn(), onNewProjectChat: vi.fn(),
      onSelectChat: vi.fn(), onCollapse: vi.fn(),
    };
    const { rerender } = render(<WorkRail client={client} projects={[]} active {...actions} />);
    expect(await screen.findByRole("button", { name: "Recent global" })).toBeTruthy();
    const projected = {
      ...recent,
      chat: { ...recent.chat, title: "Projected title", revision: recent.chat.revision + 1 },
    };

    rerender(<WorkRail client={client} projectedChatTitles={[{
      chatId: projected.chat.id, title: projected.chat.title, revision: projected.chat.revision,
    }]} projects={[]} active {...actions} />);

    expect(await screen.findByRole("button", { name: "Projected title" })).toBeTruthy();
    expect(client.list).toHaveBeenCalledOnce();
  });

  it("does not let a delayed stale list response overwrite a newer direct projection", async () => {
    let resolveRefresh!: (value: { items: CanonicalChatRecord[] }) => void;
    const client = {
      list: vi.fn()
        .mockResolvedValueOnce({ items: [recent] })
        .mockImplementationOnce(() => new Promise<{ items: CanonicalChatRecord[] }>((resolve) => { resolveRefresh = resolve; })),
    } as unknown as CanonicalChatClient;
    const events = eventHarness();
    const actions = {
      onNewGlobalChat: vi.fn(), onCreateProject: vi.fn(), onNewProjectChat: vi.fn(),
      onSelectChat: vi.fn(), onCollapse: vi.fn(),
    };
    const projected = {
      ...recent,
      chat: { ...recent.chat, title: "Newest projected title", revision: recent.chat.revision + 1 },
    };
    const { rerender } = render(<WorkRail client={client} eventSource={events.eventSource} projects={[]} active {...actions} />);
    expect(await screen.findByRole("button", { name: "Recent global" })).toBeTruthy();
    act(() => events.emit({ type: "chat.changed", chatId: recent.chat.id, cursor: 2 }));
    await waitFor(() => expect(client.list).toHaveBeenCalledTimes(2));

    rerender(<WorkRail client={client} eventSource={events.eventSource} projectedChatTitles={[{
      chatId: projected.chat.id, title: projected.chat.title, revision: projected.chat.revision,
    }]} projects={[]} active {...actions} />);
    expect(await screen.findByRole("button", { name: "Newest projected title" })).toBeTruthy();
    await act(async () => resolveRefresh({ items: [recent] }));

    expect(screen.getByRole("button", { name: "Newest projected title" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Recent global" })).toBeNull();
  });

  it("preserves every newer title projection across one delayed stale list response", async () => {
    const second = {
      ...recent,
      chat: { ...recent.chat, id: "chat_second", title: "Second old title" },
    };
    let resolveRefresh!: (value: { items: CanonicalChatRecord[] }) => void;
    const client = {
      list: vi.fn()
        .mockResolvedValueOnce({ items: [recent, second] })
        .mockImplementationOnce(() => new Promise<{ items: CanonicalChatRecord[] }>((resolve) => { resolveRefresh = resolve; })),
    } as unknown as CanonicalChatClient;
    const events = eventHarness();
    const actions = {
      onNewGlobalChat: vi.fn(), onCreateProject: vi.fn(), onNewProjectChat: vi.fn(),
      onSelectChat: vi.fn(), onCollapse: vi.fn(),
    };
    const { rerender } = render(<WorkRail client={client} eventSource={events.eventSource} projects={[]} active {...actions} />);
    expect(await screen.findByRole("button", { name: "Recent global" })).toBeTruthy();
    act(() => events.emit({ type: "chat.changed", chatId: recent.chat.id, cursor: 2 }));
    await waitFor(() => expect(client.list).toHaveBeenCalledTimes(2));

    rerender(<WorkRail client={client} eventSource={events.eventSource} projectedChatTitles={[
      { chatId: recent.chat.id, title: "First new title", revision: recent.chat.revision + 1 },
      { chatId: second.chat.id, title: "Second new title", revision: second.chat.revision + 1 },
    ]} projects={[]} active {...actions} />);
    await act(async () => resolveRefresh({ items: [recent, second] }));

    expect(screen.getByRole("button", { name: "First new title" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Second new title" })).toBeTruthy();
  });

  it("lets an authoritative equal-revision list or omission retire a title projection", async () => {
    const client = { list: vi.fn(async () => ({ items: [recent] })) } as unknown as CanonicalChatClient;
    const actions = {
      onNewGlobalChat: vi.fn(), onCreateProject: vi.fn(), onNewProjectChat: vi.fn(),
      onSelectChat: vi.fn(), onCollapse: vi.fn(),
    };
    const { rerender } = render(<WorkRail client={client} projects={[]} active {...actions} />);
    expect(await screen.findByRole("button", { name: "Recent global" })).toBeTruthy();

    rerender(<WorkRail client={client} projectedChatTitles={[{
      chatId: recent.chat.id, title: "Stale projection", revision: recent.chat.revision,
    }]} projects={[]} active {...actions} />);
    expect(screen.getByRole("button", { name: "Recent global" })).toBeTruthy();

    rerender(<WorkRail client={client} projectedChatTitles={[{
      chatId: "chat_deleted", title: "Deleted elsewhere", revision: 99,
    }]} projects={[]} active {...actions} />);
    expect(screen.queryByRole("button", { name: "Deleted elsewhere" })).toBeNull();
  });

  it("archives the selected idle chat with Shift Command A and offers the archived page", async () => {
    const updateLifecycle = vi.fn(async () => ({ ...recent, chat: { ...recent.chat, lifecycle: "archived", revision: 2 } }));
    const client = { list: vi.fn(async () => ({ items: [recent] })), updateLifecycle } as unknown as CanonicalChatClient;
    render(<WorkRail client={client} projects={[]} active activeChatId={recent.chat.id} onNewGlobalChat={vi.fn()} onCreateProject={vi.fn()} onNewProjectChat={vi.fn()} onSelectChat={vi.fn()} onCollapse={vi.fn()}/>);
    await screen.findByRole("button", { name: "Recent global" });
    fireEvent.keyDown(window, { key: "a", metaKey: true, shiftKey: true });
    await waitFor(() => expect(updateLifecycle).toHaveBeenCalledWith(recent.chat.id, { baseRevision: 1, lifecycle: "archived" }));
    expect(screen.getByRole("button", { name: "View archived" })).toBeTruthy();
  });
  it.each(["search", "toast"])("opens the archive above Agents from %s", async (entry) => {
    const client = {
      list: vi.fn(async () => ({ items: [recent] })),
      search: vi.fn(async () => ({ items: [] })),
      updateLifecycle: vi.fn(async () => ({ ...recent, chat: { ...recent.chat, lifecycle: "archived", revision: 2 } })),
      agents: { ...agentClientFixture(),
        bots: { recipes: vi.fn(async () => []), directChat: vi.fn(async () => null), directBot: vi.fn(async () => null), interactions: vi.fn(async () => []) } },
    } as unknown as CanonicalChatClient;
    render(<WorkArchiveProvider><ChatAgentsWorkspace>
      <WorkRail client={client} projects={[]} active activeChatId={recent.chat.id}
        onNewGlobalChat={vi.fn()} onCreateProject={vi.fn()} onNewProjectChat={vi.fn()} onSelectChat={vi.fn()} onCollapse={vi.fn()}/>
      <ChatAgentsContent client={client.agents} scopeKey="archive-regression">
        <WorkArchiveOutlet client={client} projects={[]}><p>Main chat</p></WorkArchiveOutlet>
      </ChatAgentsContent>
    </ChatAgentsWorkspace></WorkArchiveProvider>);
    await screen.findByRole("button", { name: "Recent global" });
    if (entry === "toast") {
      fireEvent.keyDown(window, { key: "a", metaKey: true, shiftKey: true });
      await screen.findByRole("button", { name: "View archived" });
    }
    fireEvent.click(screen.getByRole("button", { name: "Agents", exact: true }));
    await waitFor(() => expect(screen.getByText("Main chat").closest("[inert]")).toBeTruthy());
    if (entry === "search") {
      fireEvent.click(screen.getByRole("button", { name: "Search chats" }));
      fireEvent.click(screen.getByRole("tab", { name: "Archived" }));
      fireEvent.click(screen.getByRole("button", { name: "Open the archived list" }));
    } else fireEvent.click(screen.getByRole("button", { name: "View archived" }));
    expect(await screen.findByRole("heading", { name: "Archived chats" })).toBeTruthy();
  });
  it("uses the Chat rail typography and contained section headings", async () => {
    const css = await readFile(resolve(__dirname, "../../desktop/src/renderer/src/features/work/work-rail/work-rail.css"), "utf8");
    render(<style>{css}</style>);
    setup();
    const rail = screen.getByRole("navigation", { name: "Chat navigation" });
    const newChat = screen.getByRole("button", { name: "New chat" });
    const search = screen.getByRole("button", { name: "Search chats" });

    expect(rail.className).toContain("w-[240px]");
    expect(rail.className).toContain("gap-0.5");
    expect(rail.className).toContain("overflow-hidden");
    expect(screen.getByTestId("work-rail-scroll").className).toContain("overflow-y-auto");
    expect(rail.className).toContain("pt-3");
    expect(rail.className).toContain("pb-2");
    expect(rail.className).not.toContain("px-2");
    expect(screen.getByTestId("work-rail-scroll").className).toContain("pl-2.5");
    expect(rail.getAttribute("style")).toContain("background: var(--bg-surface)");
    expect(newChat.className).toContain("gap-2.5");
    expect(newChat.className).toContain("px-2.5");
    expect(newChat.className).toContain("h-8");
    expect(newChat.className).toContain("text-[13px]");
    expect(newChat.className).toContain("font-normal");
    expect(newChat.closest('[data-slot="chat-sidebar-new-chat"]')).toBeTruthy();
    expect(screen.getByTestId("work-rail-scroll").contains(search)).toBe(false);
    expect(search.closest('[data-slot="chat-sidebar-section-heading"]')).toBeNull();
    expect(search.querySelector("span")?.textContent).toBe("Search");

    const pinnedChat = await screen.findByRole("button", { name: "Pinned global" });
    fireEvent.click(screen.getByRole("button", { name: "Expand Alpha chats" }));
    const projectChatRow = chatRowIn("Alpha chat", "project")!;
    const recentChat = screen.getByRole("button", { name: "Recent global" });
    const pinnedHeading = screen.getByRole("button", { name: "Pinned" });
    const projectsHeading = screen.getByRole("button", { name: "Projects" });
    const recentsHeading = screen.getByRole("button", { name: "Done" });

    for (const item of [pinnedChat, projectChatRow, recentChat]) {
      expect(item.className).toContain("gap-2.5");
      expect(item.className).toContain("px-2.5");
      expect(item.className).toContain("py-1.5");
      expect(item.className).toContain("text-[13px]");
      expect(item.className).toContain("font-normal");
    }
    expect(getComputedStyle(projectsHeading).textTransform).toBe("none");
    expect(projectsHeading.closest(".work-rail-group-heading")).toBeTruthy();
    expect(projectsHeading.querySelector(".work-rail-section-icon")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Alpha", exact: true }).querySelector("svg.lucide-folder-open")).toBeTruthy();
    for (const heading of [pinnedHeading, projectsHeading, recentsHeading]) {
      expect(heading.className).toContain("work-rail-section-toggle");
      expect(heading.querySelector(".work-rail-section-disclosure")).toBeTruthy();
    }
  });

  it("keeps every ordinary Chat without filter/sort controls", async () => {
    const { client } = setup();
    await screen.findByRole("button", { name: "Recent global" });
    expect(screen.queryByRole("button", {name:"Sort chats"})).toBeNull();
    expect(screen.queryByRole("button", {name:"Recent"})).toBeNull();
    expect(screen.getByRole("button", {name:"Recent global"}).closest("section")?.querySelector("[aria-label=Done]")).toBeTruthy();
    expect(client.list).toHaveBeenLastCalledWith({limit:100});
  });

  it("converges two Chat rows from the shared event source without adding WorkRail polling", async () => {
    const events = eventHarness();
    const at = "2026-08-29T01:00:00.000Z";
    const acceptedA = record("chat_parallel_a", "Parallel A", { updatedAt: at, activeRunStatus: "accepted" });
    const runningA = record("chat_parallel_a", "Parallel A", { updatedAt: at, activeRunStatus: "running" });
    const failedA = record("chat_parallel_a", "Parallel A", { updatedAt: at, attention: "failed" });
    const abortedA = record("chat_parallel_a", "Parallel A", { updatedAt: at });
    const idleB = record("chat_parallel_b", "Parallel B", { updatedAt: at });
    const completedB = record("chat_parallel_b", "Parallel B", { updatedAt: at, unacknowledged: true });
    const acknowledgedB = record("chat_parallel_b", "Parallel B", { updatedAt: at, unacknowledged: false });
    const client = {
      list: vi.fn()
        .mockResolvedValueOnce({ items: [acceptedA, idleB] })
        .mockResolvedValueOnce({ items: [runningA, completedB] })
        .mockResolvedValueOnce({ items: [runningA, acknowledgedB] })
        .mockResolvedValueOnce({ items: [failedA, acknowledgedB] })
        .mockResolvedValueOnce({ items: [abortedA, acknowledgedB] })
        .mockResolvedValueOnce({ items: [abortedA, acknowledgedB] }),
    } as unknown as CanonicalChatClient;
    const setIntervalSpy = vi.spyOn(window, "setInterval");
    renderRail(client, events.eventSource);

    expect(await screen.findByLabelText("Agent running for Parallel A")).toBeTruthy();
    expect(screen.queryByLabelText("Unread Parallel B")).toBeNull();

    act(() => events.emit(chatChanged("chat_parallel_b", 2)));
    await waitFor(() => expect(screen.getByLabelText("Unread Parallel B")).toBeTruthy());
    expect(screen.getByLabelText("Agent running for Parallel A")).toBeTruthy();

    act(() => events.emit(chatChanged("chat_parallel_b", 3)));
    await waitFor(() => expect(screen.queryByLabelText("Unread Parallel B")).toBeNull());
    expect(screen.getByLabelText("Agent running for Parallel A")).toBeTruthy();

    act(() => events.emit(chatChanged("chat_parallel_a", 4)));
    await waitFor(() => expect(screen.getByLabelText("Agent failed for Parallel A")).toBeTruthy());

    act(() => events.emit(chatChanged("chat_parallel_a", 5)));
    await waitFor(() => expect(screen.queryByLabelText("Agent failed for Parallel A")).toBeNull());
    expect(screen.queryByLabelText("Unseen completion for Parallel A")).toBeNull();

    act(() => events.emit({ type: "chat.full_refresh", cursor: 6 }));
    await waitFor(() => expect(client.list).toHaveBeenCalledTimes(6));
    expect(setIntervalSpy).not.toHaveBeenCalledWith(expect.any(Function), 200);
  });

  it("does not reload the full rail for message-only stream invalidations", async () => {
    const events = eventHarness();
    const running = record("chat_streaming", "Streaming", {
      updatedAt: "2026-08-29T02:00:00.000Z",
      activeRunStatus: "running",
    });
    const completed = record("chat_streaming", "Streaming", {
      updatedAt: "2026-08-29T02:01:00.000Z",
      unacknowledged: true,
    });
    const client = {
      list: vi.fn()
        .mockResolvedValueOnce({ items: [running] })
        .mockResolvedValueOnce({ items: [completed] }),
    } as unknown as CanonicalChatClient;
    renderRail(client, events.eventSource);
    await screen.findByLabelText("Agent running for Streaming");
    expect(client.list).toHaveBeenCalledTimes(1);

    await act(async () => {
      events.emit(chatChanged(running.chat.id, 1, "run.message"));
      await Promise.resolve();
    });
    expect(client.list).toHaveBeenCalledTimes(1);

    act(() => events.emit(chatChanged(running.chat.id, 2, "run.completed")));
    await waitFor(() => expect(client.list).toHaveBeenCalledTimes(2));
    expect(await screen.findByLabelText("Unread Streaming")).toBeTruthy();
  });

  it("batches shared Chat events and refreshes again for events during an in-flight read", async () => {
    const events = eventHarness();
    let resolveInFlight!: (value: { items: CanonicalChatRecord[] }) => void;
    const inFlight = new Promise<{ items: CanonicalChatRecord[] }>((resolve) => { resolveInFlight = resolve; });
    const initial = record("chat_burst", "Burst chat", { updatedAt: "2026-08-29T02:00:00.000Z" });
    const refreshed = record("chat_burst", "Burst chat", {
      updatedAt: "2026-08-29T02:01:00.000Z",
      activeRunStatus: "running",
    });
    const client = {
      list: vi.fn()
        .mockResolvedValueOnce({ items: [initial] })
        .mockImplementationOnce(() => inFlight)
        .mockResolvedValueOnce({ items: [refreshed] }),
    } as unknown as CanonicalChatClient;
    renderRail(client, events.eventSource);
    await screen.findByRole("button", { name: "Burst chat" });

    vi.useFakeTimers();
    try {
      act(() => { for (const cursor of [1, 2, 3]) events.emit(chatChanged(initial.chat.id, cursor)); });
      expect(client.list).toHaveBeenCalledTimes(1);
      await act(() => vi.advanceTimersByTimeAsync(CHAT_NAVIGATION_EVENT_COALESCE_MS));
      expect(client.list).toHaveBeenCalledTimes(2);

      // Another burst can make the in-flight snapshot stale.
      await act(async () => {
        for (const cursor of [4, 5]) events.emit(chatChanged(initial.chat.id, cursor));
        await vi.advanceTimersByTimeAsync(CHAT_NAVIGATION_EVENT_COALESCE_MS);
      });
      expect(client.list).toHaveBeenCalledTimes(2);

      await act(async () => {
        resolveInFlight({ items: [initial] });
        await inFlight;
      });
      expect(client.list).toHaveBeenCalledTimes(3);
      expect(screen.getByLabelText("Agent running for Burst chat")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders attention ahead of running and completion for every Chat row", async () => {
    const updatedAt = "2026-08-28T12:00:00.000Z";
    const records = [
      record("chat_approval", "Approval chat", { updatedAt, attention: "approval_required", activeRunStatus: "running", unacknowledged: true }),
      record("chat_input", "Input chat", { updatedAt, attention: "input_required", activeRunStatus: "running", unacknowledged: true }),
    ];
    const client = {
      list: vi.fn(async () => ({ items: records })),
    } as unknown as CanonicalChatClient;
    renderRail(client);

    await screen.findByRole("button", { name: "Approval chat" });
    expect(screen.getByLabelText("Approval required for Approval chat")).toBeTruthy();
    expect(screen.getByLabelText("Input required for Input chat")).toBeTruthy();
    expect(screen.queryByLabelText("Agent running for Approval chat")).toBeNull();
    expect(screen.queryByLabelText("Unseen completion for Input chat")).toBeNull();
  });

  it("renders New chat as a plain leading rail row", async () => {
    const { actions } = setup();
    await screen.findByRole("button", { name: "Pinned global" });

    const newChat = screen.getByRole("button", { name: "New chat" });
    expect(newChat.className).toContain("text-left");
    expect(newChat.className).toContain("gap-2.5");
    expect(newChat.className).not.toContain("w-full");
    expect(newChat.parentElement?.getAttribute("data-slot")).toBe("chat-sidebar-new-chat");
    expect(newChat.className).toContain("px-2.5");
    expect(newChat.style.background).toBe("");
    fireEvent.click(newChat);
    expect(actions.onNewGlobalChat).toHaveBeenCalledOnce();
  });

  it("lets Chat titles use the full row width beneath overlay actions", async () => {
    setup();
    const chat = await screen.findByRole("button", { name: "Recent global" });
    const title = within(chat).getByText("Recent global");
    const actions = screen.getByRole("button", { name: "Pin Recent global" }).parentElement;

    expect(chat.className).toContain("w-full");
    expect(chat.className).not.toMatch(/\bpr-1[23456789]\b/);
    expect(title.getAttribute("title")).toBe("Recent global");
    expect(actions?.className).toContain("absolute");
    expect(actions?.className).toContain("group-focus-within/chat:opacity-100");
    expect(actions?.className).toContain("work-rail-chat-actions");
  });

  it("hides pinned Chat actions until hover or focus while preserving run status and an Unpin icon", async () => {
    const runningPinned = record("chat_running_pinned", "Running pinned", {
      pinned: true,
      updatedAt: "2026-08-28T12:00:00.000Z",
      activeRunStatus: "running",
    });
    const client = {
      list: vi.fn(async () => ({ items: [runningPinned] })),
    } as unknown as CanonicalChatClient;
    renderRail(client);

    const chat = await screen.findByRole("button", { name: "Running pinned" });
    const pin = screen.getByRole("button", { name: "Unpin Running pinned" });
    const remove = screen.getByRole("button", { name: "Actions for Running pinned" });
    const actions = pin.parentElement as HTMLElement;
    const expectedIcon = render(<PinOffIcon size={13} aria-hidden />).container.querySelector("svg");

    expect(within(chat).getByLabelText("Agent running for Running pinned")).toBeTruthy();
    expect(actions.className).toContain("gap-0.5");
    expect(actions.className).toContain("opacity-0");
    expect(actions.className).toContain("pointer-events-none");
    expect(actions.className).toContain("group-hover/chat:pointer-events-auto");
    expect(actions.className).toContain("group-focus-within/chat:pointer-events-auto");
    expect(actions.className).toContain("group-hover/chat:opacity-100");
    expect(actions.className).toContain("group-focus-within/chat:opacity-100");
    expect(remove.className).toContain("size-6");
    expect(pin.querySelector("svg")?.isEqualNode(expectedIcon ?? null)).toBe(true);

    pin.focus();
    expect(document.activeElement).toBe(pin);
  });

  it("keeps an old long Chat title accessible and selectable", async () => {
    const longTitle = "A previously saved Chat title that is intentionally long enough to overflow the narrow Recents rail ".repeat(2).trim();
    const longChat = record("chat_old_long", longTitle, { updatedAt: "2026-08-28T12:00:00.000Z" });
    const client = { list: vi.fn(async () => ({ items: [longChat] })) } as unknown as CanonicalChatClient;
    const onSelectChat = vi.fn();
    render(<WorkRail client={client} projects={[]} active onNewGlobalChat={vi.fn()} onCreateProject={vi.fn()}
      onNewProjectChat={vi.fn()} onSelectChat={onSelectChat} onCollapse={vi.fn()} />);

    const chat = await screen.findByRole("button", { name: longTitle });
    expect(within(chat).getByTitle(longTitle).textContent).toBe(longTitle);
    fireEvent.click(chat);
    await waitFor(()=>expect(onSelectChat).toHaveBeenCalledWith(longChat));
  });

  it("keeps a short Chat title accessible and selectable", async () => {
    const { actions } = setup();
    const chat = await screen.findByRole("button", { name: "Recent global" });
    expect(within(chat).getByTitle("Recent global").textContent).toBe("Recent global");
    fireEvent.click(chat);
    await waitFor(()=>expect(actions.onSelectChat).toHaveBeenCalledWith(recent));
  });

  it("preserves selected pinned Chat actions with the bounded title", async () => {
    const client = { list: vi.fn(async () => ({ items: [pinned] })) } as unknown as CanonicalChatClient;
    render(
      <WorkRail client={client} projects={[]} active activeChatId="chat_pinned"
        onNewGlobalChat={vi.fn()} onCreateProject={vi.fn()} onNewProjectChat={vi.fn()}
        onSelectChat={vi.fn()} onCollapse={vi.fn()} />,
    );
    const chat = await screen.findByRole("button", { name: "Pinned global" });
    const unpin = screen.getByRole("button", { name: "Unpin Pinned global" });
    expect(chat.getAttribute("aria-current")).toBe("page");
    expect(within(chat).getByTitle("Pinned global")).toBeTruthy();
    unpin.focus();
    expect(document.activeElement).toBe(unpin);
  });

  it("opens an autofocused Chat search dialog from the top of the rail", async () => {
    setup();
    await screen.findByRole("button", { name: "Recent global" });

    fireEvent.click(screen.getByRole("button", { name: "Search chats" }));

    expect(screen.getByRole("dialog", { name: "Search chats" })).toBeTruthy();
    const search = screen.getByRole("searchbox", { name: "Search chats" });
    const searchGroup = search.parentElement as HTMLElement;
    expect(document.activeElement).toBe(search);
    expect(searchGroup.className).toContain("chat-search-field");
    expect(searchGroup.className).not.toContain("focus-within:ring-2");
    expect(searchGroup.className).not.toContain("focus-within:ring-[var(--accent)]");
    expect(search.className).toContain("appearance-none");
    expect(search.className).toContain("border-0");
    expect(search.className).toContain("shadow-none");
    expect(search.className).toContain("focus:ring-0");
    expect((search as HTMLElement).style.borderStyle).toBe("none");
    expect((search as HTMLElement).style.borderWidth).toBe("0px");
    expect((search as HTMLElement).style.borderRadius).toBe("0px");
    expect((search as HTMLElement).style.boxShadow).toBe("none");
    expect((search as HTMLElement).style.outline).toBe("none");

    fireEvent.change(search, { target: { value: "recent" } });
    fireEvent.click(screen.getByRole("button", { name: "Clear Chat search" }));

    expect((search as HTMLInputElement).value).toBe("");
    expect(document.activeElement).toBe(search);
    expect(screen.getByRole("dialog", { name: "Search chats" })).toBeTruthy();
  });

  it("navigates bounded canonical Chat search results without creating a thread", async () => {
    const global = record("chat_global_deploy", "Deploy release", {
      updatedAt: "2026-08-28T11:00:00.000Z",
    });
    const inProject = record("chat_project_deploy", "Deploy release", {
      projectId: "project_alpha_id",
      updatedAt: "2026-08-28T12:00:00.000Z",
    });
    const client = {
      list: vi.fn(async () => ({ items: [global, inProject] })),
      search: vi.fn(async () => ({ items: [inProject, global] })),
    } as unknown as CanonicalChatClient;
    const actions = {
      onNewGlobalChat: vi.fn(),
      onCreateProject: vi.fn(),
      onNewProjectChat: vi.fn(),
      onSelectChat: vi.fn(),
      onCollapse: vi.fn(),
    };
    render(<WorkRail client={client} projects={[alpha]} active {...actions} />);
    await screen.findAllByRole("button", { name: "Deploy release" });
    fireEvent.click(screen.getByRole("button", { name: "Search chats" }));
    const search = screen.getByRole("searchbox", { name: "Search chats" });
    fireEvent.change(search, { target: { value: "deploy" } });

    const projectResult = await screen.findByRole("option", { name: "Deploy release, Alpha" });
    const globalResult = screen.getByRole("option", { name: "Deploy release, Global" });
    expect(projectResult.getAttribute("aria-selected")).toBe("true");
    expect(globalResult.getAttribute("aria-selected")).toBe("false");
    expect(search.getAttribute("aria-activedescendant")).toBe(projectResult.id);
    expect(search.getAttribute("aria-autocomplete")).toBe("list");
    expect(search.getAttribute("aria-expanded")).toBe("true");
    expect(projectResult.tabIndex).toBe(-1);
    expect(globalResult.tabIndex).toBe(-1);

    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(globalResult.getAttribute("aria-selected")).toBe("true");
    expect(search.getAttribute("aria-activedescendant")).toBe(globalResult.id);
    fireEvent.keyDown(search, { key: "Enter" });

    await waitFor(()=>expect(actions.onSelectChat).toHaveBeenCalledWith(global));
    expect(actions.onNewGlobalChat).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "Search chats" })).toBeNull();
  });

  it("routes a Project search result and dismisses the modal with Escape", async () => {
    const { actions } = setup();
    await screen.findByRole("button", { name: "Recent global" });
    fireEvent.click(screen.getByRole("button", { name: "Search chats" }));
    const search = screen.getByRole("searchbox", { name: "Search chats" });
    fireEvent.change(search, { target: { value: "alpha" } });
    fireEvent.click(await screen.findByRole("option", { name: "Alpha chat, Alpha" }));

    await waitFor(()=>expect(actions.onSelectChat).toHaveBeenCalledWith(projectChat, alpha));
    expect(screen.queryByRole("dialog", { name: "Search chats" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Search chats" }));
    const reopenedSearch = screen.getByRole("searchbox", { name: "Search chats" });
    expect((reopenedSearch as HTMLInputElement).value).toBe("");
    fireEvent.keyDown(reopenedSearch, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Search chats" })).toBeNull();
  });

  it("shows no-result and stale-result states from the retained canonical index", async () => {
    const events = eventHarness();
    const client = {
      list: vi.fn()
        .mockResolvedValueOnce({ items: [recent] })
        .mockRejectedValueOnce(new Error("private refresh detail")),
    } as unknown as CanonicalChatClient;
    renderRail(client, events.eventSource);
    await screen.findByRole("button", { name: "Recent global" });
    fireEvent.click(screen.getByRole("button", { name: "Search chats" }));
    const search = screen.getByRole("searchbox", { name: "Search chats" });
    fireEvent.change(search, { target: { value: "missing" } });
    expect(screen.getByText("No chats found.")).toBeTruthy();

    fireEvent.change(search, { target: { value: "" } });
    act(() => events.emit({ type: "chat.full_refresh", cursor: 2 }));

    expect(await screen.findByText("Showing recently loaded chats. Refresh failed.")).toBeTruthy();
    expect(screen.getByRole("option", { name: "Recent global, Global" })).toBeTruthy();
  });

  it("keeps Chat search usable across initial loading and safe error states", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let rejectLoad!: (error: Error) => void;
    const pendingLoad = new Promise<never>((_resolve, reject) => { rejectLoad = reject; });
    const client = { list: vi.fn(() => pendingLoad) } as unknown as CanonicalChatClient;
    renderRail(client);
    fireEvent.click(screen.getByRole("button", { name: "Search chats" }));
    const dialog = screen.getByRole("dialog", { name: "Search chats" });

    expect(within(dialog).getByText("Loading chats…")).toBeTruthy();

    await act(async () => {
      rejectLoad(new Error("private gateway detail"));
      await pendingLoad.catch(() => {});
    });

    expect((await within(dialog).findByRole("alert")).textContent).toBe("Chats could not be loaded.");
  });

  it("refreshes moved Chat placement from events while route selection reuses the list", async () => {
    const global = record("chat_moved", "Moved chat", {
      updatedAt: "2026-08-28T14:00:00.000Z",
    });
    const inAlpha = { ...global, projectId: "project_alpha_id" };
    const inBeta = { ...global, projectId: "project_beta_id" };
    const events=eventHarness();
    const client = {
      list: vi.fn()
        .mockResolvedValueOnce({ items: [global] })
        .mockResolvedValueOnce({ items: [inAlpha] })
        .mockResolvedValueOnce({ items: [inBeta] }),
    } as unknown as CanonicalChatClient;
    const actions = {
      onNewGlobalChat: vi.fn(),
      onCreateProject: vi.fn(),
      onNewProjectChat: vi.fn(),
      onSelectChat: vi.fn(),
      onCollapse: vi.fn(),
    };
    const { rerender } = render(
      <WorkRail
        client={client}
        eventSource={events.eventSource}
        projects={[alpha, beta]}
        active
        activeChatId="chat_moved"
        {...actions}
      />,
    );
    expect(await screen.findByRole("button", { name: "Moved chat" })).toBeTruthy();

    rerender(
      <WorkRail
        client={client}
        eventSource={events.eventSource}
        projects={[alpha, beta]}
        active
        activeChatId="chat_moved"
        activeProjectSlug="alpha"
        {...actions}
      />,
    );
    expect(client.list).toHaveBeenCalledTimes(1);
    act(()=>events.emit(chatChanged("chat_moved",1)));
    await waitFor(() => expect(client.list).toHaveBeenCalledTimes(2));
    const alphaRow = screen.getByRole("button", { name: "Alpha" });
    fireEvent.click(screen.getByRole("button", { name: "Expand Alpha chats" }));
    expect(within(alphaRow.closest(".work-rail-project")!.parentElement!).getByRole("button", { name: "Moved chat" })).toBeTruthy();

    rerender(
      <WorkRail
        client={client}
        eventSource={events.eventSource}
        projects={[alpha, beta]}
        active
        activeChatId="chat_moved"
        activeProjectSlug="beta"
        {...actions}
      />,
    );
    expect(client.list).toHaveBeenCalledTimes(2);
    act(()=>events.emit(chatChanged("chat_moved",2)));
    await waitFor(() => expect(client.list).toHaveBeenCalledTimes(3));
    const betaRow = screen.getByRole("button", { name: "Beta" });
    fireEvent.click(screen.getByRole("button", { name: "Expand Beta chats" }));
    expect(within(betaRow.closest(".work-rail-project")!.parentElement!).getByRole("button", { name: "Moved chat" })).toBeTruthy();
  });

  it("loads bounded canonical Chat pages without a Project filter", async () => {
    const older = record("chat_older", "Older chat", {
      updatedAt: "2026-08-27T10:00:00.000Z",
    });
    const client = {
      list: vi.fn()
        .mockResolvedValueOnce({ items: [recent], nextCursor: "chatcur_page2" })
        .mockResolvedValueOnce({ items: [older] }),
    } as unknown as CanonicalChatClient;
    render(
      <WorkRail
        client={client}
        projects={[alpha]}
        active
        onNewGlobalChat={vi.fn()}
        onCreateProject={vi.fn()}
        onNewProjectChat={vi.fn()}
        onSelectChat={vi.fn()}
        onCollapse={vi.fn()}
      />,
    );

    expect(await screen.findByRole("button", { name: "Older chat" })).toBeTruthy();
    expect(client.list).toHaveBeenNthCalledWith(1, { limit: 100 });
    expect(client.list).toHaveBeenNthCalledWith(2, { limit: 100, cursor: "chatcur_page2" });
  });

  it("logs a classified initial-load failure while showing the safe rail error", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const client = {
      list: vi.fn(async () => { throw new TypeError("private gateway detail"); }),
    } as unknown as CanonicalChatClient;
    render(
      <WorkRail
        client={client}
        projects={[alpha]}
        active
        onNewGlobalChat={vi.fn()}
        onCreateProject={vi.fn()}
        onNewProjectChat={vi.fn()}
        onSelectChat={vi.fn()}
        onCollapse={vi.fn()}
      />,
    );

    expect((await screen.findByRole("alert")).textContent).toBe("Chats could not be loaded.");
    expect(warn).toHaveBeenCalledWith("[chat-navigation] List unavailable:", "TypeError");
  });

  it("loads a newly created Chat on its event and does not reload for route selection", async () => {
    const created = record("chat_created", "Created chat", {
      updatedAt: "2026-08-28T13:00:00.000Z",
    });
    const events=eventHarness();
    const client = {
      list: vi.fn()
        .mockResolvedValueOnce({ items: [recent] })
        .mockResolvedValueOnce({ items: [created, recent] }),
    } as unknown as CanonicalChatClient;
    const actions = {
      onNewGlobalChat: vi.fn(),
      onCreateProject: vi.fn(),
      onNewProjectChat: vi.fn(),
      onSelectChat: vi.fn(),
      onCollapse: vi.fn(),
    };
    const { rerender } = render(
      <WorkRail client={client} eventSource={events.eventSource} projects={[alpha]} active {...actions} />,
    );
    expect(await screen.findByRole("button", { name: "Recent global" })).toBeTruthy();

    rerender(
      <WorkRail
        client={client}
        eventSource={events.eventSource}
        projects={[alpha]}
        active
        activeChatId="chat_created"
        {...actions}
      />,
    );

    expect(client.list).toHaveBeenCalledTimes(1);
    act(()=>events.emit(chatChanged("chat_created",1,"chat.created")));
    expect(await screen.findByRole("button", { name: "Created chat" })).toBeTruthy();
  });

  it("keeps section and Project disclosure state independent", async () => {
    setup();
    expect(await screen.findByRole("button", { name: "Pinned global" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Recent global" })).toBeTruthy();
    expect(chatRowIn("Alpha chat", "recent")).toBeTruthy();
    expect(chatRowIn("Alpha chat", "project")).toBeUndefined();

    fireEvent.click(screen.getByRole("button", { name: "Expand Alpha chats" }));
    expect(chatRowIn("Alpha chat", "project")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Pinned" }));
    expect(screen.queryByRole("button", { name: "Pinned global" })).toBeNull();
    expect(chatRowIn("Alpha chat", "project")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Recent global" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Projects" }));
    expect(screen.queryByRole("button", { name: "Alpha" })).toBeNull();
    expect(screen.getByRole("button", { name: "Recent global" })).toBeTruthy();
  });

  it("exposes keyboard-reachable global, Project, Chat, and collapse actions without Board", async () => {
    const { actions } = setup();
    await screen.findByRole("button", { name: "Pinned global" });

    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    fireEvent.click(screen.getByRole("button", { name: "Create project" }));
    fireEvent.click(screen.getByRole("button", { name: "Expand Alpha chats" }));

    const compose = screen.getByRole("button", { name: "New chat in Alpha" });
    expect(screen.queryByRole("button", { name: "Open Alpha board" })).toBeNull();
    compose.focus();
    expect(document.activeElement).toBe(compose);
    expect(compose.className).toContain("focus-visible");
    expect(compose.parentElement?.className).toContain("work-rail-project-actions");
    fireEvent.click(compose);
    fireEvent.click(screen.getByRole("button", { name: "Hide Chat navigation" }));
    fireEvent.click(chatRowIn("Alpha chat", "project")!);

    expect(actions.onNewGlobalChat).toHaveBeenCalledOnce();
    expect(actions.onCreateProject).toHaveBeenCalledOnce();
    expect(actions.onNewProjectChat).toHaveBeenCalledWith(alpha);
    expect(actions.onCollapse).toHaveBeenCalledOnce();
    await waitFor(()=>expect(actions.onSelectChat).toHaveBeenCalledWith(projectChat, alpha));
  });

  it("pins and unpins through the canonical client and updates unique placement", async () => {
    const { client } = setup();
    await screen.findByRole("button", { name: "Recent global" });

    fireEvent.click(screen.getByRole("button", { name: "Pin Recent global" }));
    await waitFor(() => expect(client.updateUserState).toHaveBeenCalledWith("chat_recent", { pinned: true }));
    expect(await screen.findByRole("button", { name: "Unpin Recent global" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Unpin Pinned global" }));
    await waitFor(() => expect(client.updateUserState).toHaveBeenCalledWith("chat_pinned", { pinned: false }));
    expect(await screen.findByRole("button", { name: "Pin Pinned global" })).toBeTruthy();
  });

  it("logs a classified pin failure and restores the row action", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const records = [recent];
    const client = {
      list: vi.fn(async () => ({ items: records })),
      updateUserState: vi.fn(async () => { throw new Error("private gateway detail"); }),
    } as unknown as CanonicalChatClient;
    render(
      <WorkRail
        client={client}
        projects={[]}
        active
        onNewGlobalChat={vi.fn()}
        onCreateProject={vi.fn()}
        onNewProjectChat={vi.fn()}
        onSelectChat={vi.fn()}
        onCollapse={vi.fn()}
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Pin Recent global" }));
    await waitFor(() => expect(warn).toHaveBeenCalledWith(
      "[work] Chat pin update failed:",
      "Error",
    ));
    expect(screen.queryByText("Chats could not be loaded.")).toBeNull();
    expect(screen.getByText("Chat pin could not be updated.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Pin Recent global" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("clears a stale pin error after a successful route reload", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const client = {
      list: vi.fn(async () => ({ items: [recent] })),
      updateUserState: vi.fn(async () => { throw new Error("private gateway detail"); }),
    } as unknown as CanonicalChatClient;
    const props = {
      client,
      projects: [] as Project[],
      active: true,
      onNewGlobalChat: vi.fn(),
      onCreateProject: vi.fn(),
      onNewProjectChat: vi.fn(),
      onSelectChat: vi.fn(),
      onCollapse: vi.fn(),
    };
    const { rerender } = render(<WorkRail {...props} activeChatId="chat_before" />);

    fireEvent.click(await screen.findByRole("button", { name: "Pin Recent global" }));
    expect(await screen.findByText("Chat pin could not be updated.")).toBeTruthy();

    rerender(<WorkRail {...props} activeChatId="chat_after" />);
    await waitFor(() => expect(client.list).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText("Chat pin could not be updated.")).toBeNull());
    expect(warn).toHaveBeenCalledWith("[work] Chat pin update failed:", "Error");
  });

  it("clears a stale pin error when the next route reload fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const events=eventHarness();
    const client = {
      list: vi.fn()
        .mockResolvedValueOnce({ items: [recent] })
        .mockRejectedValueOnce(new Error("route reload failed")),
      updateUserState: vi.fn(async () => { throw new Error("private gateway detail"); }),
    } as unknown as CanonicalChatClient;
    const props = {
      client,eventSource:events.eventSource,
      projects: [] as Project[],
      active: true,
      onNewGlobalChat: vi.fn(),
      onCreateProject: vi.fn(),
      onNewProjectChat: vi.fn(),
      onSelectChat: vi.fn(),
      onCollapse: vi.fn(),
    };
    const { rerender } = render(<WorkRail {...props} activeChatId="chat_before" />);

    fireEvent.click(await screen.findByRole("button", { name: "Pin Recent global" }));
    expect(await screen.findByText("Chat pin could not be updated.")).toBeTruthy();

    rerender(<WorkRail {...props} activeChatId="chat_after" />);
    expect(client.list).toHaveBeenCalledTimes(1);
    act(()=>events.emit(chatChanged("chat_recent",1)));
    expect(await screen.findByText("Chats could not be loaded.")).toBeTruthy();
    expect(screen.queryByText("Chat pin could not be updated.")).toBeNull();
  });

  it("does not surface a pin failure from a previous route", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let rejectPin!: (error: Error) => void;
    const pinRequest = new Promise<never>((_resolve, reject) => {
      rejectPin = reject;
    });
    const client = {
      list: vi.fn(async () => ({ items: [recent] })),
      updateUserState: vi.fn(() => pinRequest),
    } as unknown as CanonicalChatClient;
    const props = {
      client,
      projects: [] as Project[],
      active: true,
      onNewGlobalChat: vi.fn(),
      onCreateProject: vi.fn(),
      onNewProjectChat: vi.fn(),
      onSelectChat: vi.fn(),
      onCollapse: vi.fn(),
    };
    const { rerender } = render(<WorkRail {...props} activeChatId="chat_before" />);

    fireEvent.click(await screen.findByRole("button", { name: "Pin Recent global" }));
    await waitFor(() => expect(client.updateUserState).toHaveBeenCalledOnce());

    rerender(<WorkRail {...props} activeChatId="chat_after" />);
    await waitFor(() => expect(client.list).toHaveBeenCalledTimes(1));
    rerender(<WorkRail {...props} activeChatId="chat_before" />);
    await waitFor(() => expect(client.list).toHaveBeenCalledTimes(1));
    rejectPin(new Error("private gateway detail"));

    await waitFor(() => expect(warn).toHaveBeenCalledWith(
      "[work] Chat pin update failed:",
      "Error",
    ));
    expect(screen.queryByText("Chat pin could not be updated.")).toBeNull();
  });

  it("does not carry title versions across runtime clients with the same chat id", async () => {
    const previous = { ...recent, chat: { ...recent.chat, title: "Previous computer", titleVersion: 10, revision: 100 } };
    const replacement = { ...recent, chat: { ...recent.chat, title: "Current computer", titleVersion: 1, revision: 2 } };
    const first = { list: vi.fn(async () => ({ items: [previous] })) } as unknown as CanonicalChatClient;
    const second = { list: vi.fn(async () => ({ items: [replacement] })) } as unknown as CanonicalChatClient;
    const props = { projects: [], active: true, onNewGlobalChat: vi.fn(), onCreateProject: vi.fn(),
      onNewProjectChat: vi.fn(), onSelectChat: vi.fn(), onCollapse: vi.fn() };
    const view = render(<WorkRail {...props} client={first} />);
    await screen.findByRole("button", { name: "Previous computer" });
    view.rerender(<WorkRail {...props} client={second} />);
    expect(await screen.findByRole("button", { name: "Current computer" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Previous computer" })).toBeNull();
  });

  it("does not surface a pin failure from a replaced client", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let rejectPin!: (error: Error) => void;
    const pinRequest = new Promise<never>((_resolve, reject) => {
      rejectPin = reject;
    });
    const originalClient = {
      list: vi.fn(async () => ({ items: [recent] })),
      updateUserState: vi.fn(() => pinRequest),
    } as unknown as CanonicalChatClient;
    const replacementClient = {
      list: vi.fn(async () => ({ items: [recent] })),
      updateUserState: vi.fn(),
    } as unknown as CanonicalChatClient;
    const props = {
      projects: [] as Project[],
      active: true,
      activeChatId: "chat_same_route",
      onNewGlobalChat: vi.fn(),
      onCreateProject: vi.fn(),
      onNewProjectChat: vi.fn(),
      onSelectChat: vi.fn(),
      onCollapse: vi.fn(),
    };
    const { rerender } = render(<WorkRail {...props} client={originalClient} />);

    fireEvent.click(await screen.findByRole("button", { name: "Pin Recent global" }));
    await waitFor(() => expect(originalClient.updateUserState).toHaveBeenCalledOnce());

    rerender(<WorkRail {...props} client={replacementClient} />);
    await waitFor(() => expect(replacementClient.list).toHaveBeenCalledOnce());
    rejectPin(new Error("private gateway detail"));

    await waitFor(() => expect(screen.getByRole("button", { name: "Pin Recent global" })).toBeTruthy());
    expect(screen.queryByText("Chat pin could not be updated.")).toBeNull();
  });

  it("does not apply a stale pin success or clear replacement pin progress", async () => {
    let resolveOriginalPin!: (record: CanonicalChatRecord) => void;
    const originalPinRequest = new Promise<CanonicalChatRecord>((resolve) => {
      resolveOriginalPin = resolve;
    });
    const replacementPinRequest = new Promise<CanonicalChatRecord>(() => {});
    const originalClient = {
      list: vi.fn(async () => ({ items: [recent] })),
      updateUserState: vi.fn(() => originalPinRequest),
    } as unknown as CanonicalChatClient;
    const replacementClient = {
      list: vi.fn(async () => ({ items: [recent] })),
      updateUserState: vi.fn(() => replacementPinRequest),
    } as unknown as CanonicalChatClient;
    const props = {
      projects: [] as Project[],
      active: true,
      activeChatId: "chat_same_route",
      onNewGlobalChat: vi.fn(),
      onCreateProject: vi.fn(),
      onNewProjectChat: vi.fn(),
      onSelectChat: vi.fn(),
      onCollapse: vi.fn(),
    };
    const { rerender } = render(<WorkRail {...props} client={originalClient} />);

    fireEvent.click(await screen.findByRole("button", { name: "Pin Recent global" }));
    await waitFor(() => expect(originalClient.updateUserState).toHaveBeenCalledOnce());

    rerender(<WorkRail {...props} client={replacementClient} />);
    await waitFor(() => expect(replacementClient.list).toHaveBeenCalledOnce());
    const replacementPin = await screen.findByRole("button", { name: "Pin Recent global" });
    await waitFor(() => expect((replacementPin as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(replacementPin);
    await waitFor(() => expect(replacementClient.updateUserState).toHaveBeenCalledOnce());

    await act(async () => {
      resolveOriginalPin(record("chat_recent", "Recent global", {
        pinned: true,
        updatedAt: "2026-08-28T10:01:00.000Z",
      }));
      await originalPinRequest;
    });

    expect(screen.queryByRole("button", { name: "Unpin Recent global" })).toBeNull();
    expect((screen.getByRole("button", { name: "Pin Recent global" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("publishes an accepted pin across a tab round-trip without clearing newer pin progress", async () => {
    let resolveOriginalPin!: (record: CanonicalChatRecord) => void;
    const originalPinRequest = new Promise<CanonicalChatRecord>((resolve) => {
      resolveOriginalPin = resolve;
    });
    const replacementPinRequest = new Promise<CanonicalChatRecord>(() => {});
    const client = {
      list: vi.fn(async () => ({ items: [recent] })),
      updateUserState: vi.fn()
        .mockImplementationOnce(() => originalPinRequest)
        .mockImplementationOnce(() => replacementPinRequest),
    } as unknown as CanonicalChatClient;
    const props = {
      client,
      projects: [] as Project[],
      activeChatId: "chat_same_route",
      onNewGlobalChat: vi.fn(),
      onCreateProject: vi.fn(),
      onNewProjectChat: vi.fn(),
      onSelectChat: vi.fn(),
      onCollapse: vi.fn(),
    };
    const { rerender } = render(<WorkRail {...props} active />);

    fireEvent.click(await screen.findByRole("button", { name: "Pin Recent global" }));
    await waitFor(() => expect(client.updateUserState).toHaveBeenCalledOnce());

    rerender(<WorkRail {...props} active={false} />);
    rerender(<WorkRail {...props} active />);
    await waitFor(() => expect(client.list).toHaveBeenCalledTimes(1));
    const replacementPin = await screen.findByRole("button", { name: "Pin Recent global" });
    await waitFor(() => expect((replacementPin as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(replacementPin);
    await waitFor(() => expect(client.updateUserState).toHaveBeenCalledTimes(2));

    await act(async () => {
      resolveOriginalPin(record("chat_recent", "Recent global", {
        pinned: true,
        updatedAt: "2026-08-28T10:01:00.000Z",
      }));
      await originalPinRequest;
    });

    expect((screen.getByRole("button", { name: "Unpin Recent global" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("moves a Chat through the existing-project submenu with CAS and retains old placement on failure", async () => {
    const {client} = setup();
    const updated = {...recent,projectId:alpha.id,chat:{...recent.chat,revision:2}};
    client.updateProject=vi.fn().mockRejectedValueOnce(new Error("private failure")).mockResolvedValueOnce(updated);
    fireEvent.contextMenu(await screen.findByRole("button",{name:"Recent global"}));
    const trigger=await screen.findByRole("menuitem",{name:"Move to project"});
    fireEvent.keyDown(trigger,{key:"ArrowRight"});
    fireEvent.click(await screen.findByRole("menuitem",{name:"Alpha"}));
    await screen.findByRole("alert");
    expect(screen.getByRole("button",{name:"Recent global"}).closest('[data-placement]')?.getAttribute("data-placement")).toBe("recent");
    fireEvent.contextMenu(screen.getByRole("button",{name:"Recent global"}));
    fireEvent.keyDown(await screen.findByRole("menuitem",{name:"Move to project"}),{key:"ArrowRight"});
    fireEvent.click(await screen.findByRole("menuitem",{name:"Alpha"}));
    await waitFor(()=>expect(client.updateProject).toHaveBeenCalledTimes(2));
    expect(await screen.findAllByRole("button", { name: "Recent global" })).toHaveLength(2);
    expect(chatRowIn("Recent global", "project")).toBeTruthy();
    expect(chatRowIn("Recent global", "recent")).toBeTruthy();
    expect(client.updateProject).toHaveBeenLastCalledWith("chat_recent",{baseRevision:1,projectId:alpha.id});
  });

  it("shows Rename, Pin, and Delete in the Chat context menu", async () => {
    setup();
    const recentChat = await screen.findByRole("button", { name: "Recent global" });

    fireEvent.contextMenu(recentChat, { clientX: 120, clientY: 160 });

    expect(await screen.findByRole("menuitem", { name: "Rename" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Pin" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Delete" })).toBeTruthy();
  });

  it("renames a Chat from a rail double-click and updates the visible projection", async () => {
    const { client, actions } = setup();
    const recentChat = await screen.findByRole("button", { name: "Recent global" });

    fireEvent.click(recentChat, { detail: 1 });
    fireEvent.click(recentChat, { detail: 2 });
    fireEvent.doubleClick(recentChat, { detail: 2 });
    const input = await screen.findByRole("textbox", { name: "Rename Recent global" });
    // The input can appear before the editor's passive focus/select effect runs.
    await waitFor(() => {
      expect((input as HTMLInputElement).selectionStart).toBe(0);
      expect((input as HTMLInputElement).selectionEnd).toBe("Recent global".length);
    });
    fireEvent.change(input, { target: { value: "  Release plan  " } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(client.updateTitle).toHaveBeenCalledWith("chat_recent", {
      expectedTitleVersion: 0,
      title: "Release plan",
    }));
    expect(await screen.findByRole("button", { name: "Release plan" })).toBeTruthy();
    expect(actions.onSelectChat).not.toHaveBeenCalled();
  });

  it("opens the same rename editor from the context menu and Escape restores the title", async () => {
    const { client } = setup();
    const recentChat = await screen.findByRole("button", { name: "Recent global" });
    fireEvent.contextMenu(recentChat);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));

    const input = await screen.findByRole("textbox", { name: "Rename Recent global" });
    fireEvent.change(input, { target: { value: "Discard me" } });
    fireEvent.keyDown(input, { key: "Escape" });

    expect(screen.getByRole("button", { name: "Recent global" })).toBeTruthy();
    expect(client.updateTitle).not.toHaveBeenCalled();
  });

  it("commits a changed title on blur and retains the draft after a safe failure", async () => {
    const { client } = setup();
    const updateTitle = client.updateTitle as ReturnType<typeof vi.fn>;
    const recentChat = await screen.findByRole("button", { name: "Recent global" });

    fireEvent.doubleClick(recentChat);
    const input = await screen.findByRole("textbox", { name: "Rename Recent global" });
    fireEvent.change(input, { target: { value: "Blurred title" } });
    fireEvent.blur(input);
    expect(await screen.findByRole("button", { name: "Blurred title" })).toBeTruthy();

    updateTitle.mockRejectedValueOnce(new Error("private gateway detail"));
    fireEvent.doubleClick(screen.getByRole("button", { name: "Blurred title" }));
    const retryInput = await screen.findByRole("textbox", { name: "Rename Blurred title" });
    fireEvent.change(retryInput, { target: { value: "Will fail" } });
    fireEvent.keyDown(retryInput, { key: "Enter" });

    expect((await screen.findByRole("alert")).textContent).toBe("The Chat could not be renamed. Try again.");
    expect((screen.getByRole("textbox", { name: "Rename Blurred title" }) as HTMLInputElement).value).toBe("Will fail");
  });

  it("blocks a second row from entering rename while the first rename is pending", async () => {
    let resolveRename!: (value: CanonicalChatRecord) => void;
    const pendingRename = new Promise<CanonicalChatRecord>((resolve) => {
      resolveRename = resolve;
    });
    const { client } = setup();
    const updateTitle = client.updateTitle as ReturnType<typeof vi.fn>;
    updateTitle.mockImplementationOnce(() => pendingRename);

    fireEvent.doubleClick(await screen.findByRole("button", { name: "Recent global" }));
    const input = await screen.findByRole("textbox", { name: "Rename Recent global" });
    fireEvent.change(input, { target: { value: "Pending title" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(updateTitle).toHaveBeenCalledTimes(1));

    fireEvent.doubleClick(screen.getByRole("button", { name: "Pinned global" }));
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    });
    expect(screen.queryByRole("textbox", { name: "Rename Pinned global" })).toBeNull();

    await act(async () => {
      resolveRename({
        ...recent,
        chat: { ...recent.chat, title: "Pending title", revision: 2 },
      });
      await pendingRename;
    });
    expect(await screen.findByRole("button", { name: "Pending title" })).toBeTruthy();
  });

  it("deletes a Chat from its hover menu after confirmation", async () => {
    const { client } = setup();
    await screen.findByRole("button", { name: "Recent global" });

    fireEvent.contextMenu(screen.getByRole("button", { name: "Recent global" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete chat" }));

    await waitFor(() => expect(client.delete).toHaveBeenCalledWith(
      "chat_recent",
      expect.any(String),
    ));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Recent global" })).toBeNull());
  });

  it("publishes a delayed deletion after a route switch without invoking the old navigation callback", async () => {
    let resolveDelete!: (value: { chatId: string; deletedAt: string }) => void;
    const pendingDelete = new Promise<{ chatId: string; deletedAt: string }>((resolve) => {
      resolveDelete = resolve;
    });
    const client = {
      list: vi.fn(async () => ({ items: [recent] })),
      delete: vi.fn(() => pendingDelete),
    } as unknown as CanonicalChatClient;
    const onChatDeleted = vi.fn();
    const props = {
      client,
      projects: [] as Project[],
      active: true,
      onNewGlobalChat: vi.fn(),
      onCreateProject: vi.fn(),
      onNewProjectChat: vi.fn(),
      onSelectChat: vi.fn(),
      onCollapse: vi.fn(),
      onChatDeleted,
    };
    const { rerender } = render(
      <WorkRail {...props} activeChatId="chat_original_scope" />,
    );

    fireEvent.contextMenu(await screen.findByRole("button", { name: "Recent global" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete chat" }));
    await waitFor(() => expect(client.delete).toHaveBeenCalledOnce());

    rerender(<WorkRail {...props} activeChatId="chat_replacement_scope" />);
    await waitFor(() => expect(client.list).toHaveBeenCalledTimes(1));

    await act(async () => {
      resolveDelete({
        chatId: recent.chat.id,
        deletedAt: "2026-08-28T13:00:00.000Z",
      });
      await pendingDelete;
    });

    expect(screen.queryByRole("button", { name: "Recent global" })).toBeNull();
    expect(onChatDeleted).not.toHaveBeenCalled();
  });

  it.each(["single", "project"])("keeps a newer chat selection when a delayed %s archive commits", async (kind) => {
    const target = kind === "project" ? projectChat : recent;
    let finish!: (value: unknown) => void;
    const pending = new Promise<unknown>(resolve => { finish = resolve; });
    const client = { list: vi.fn(async () => ({ items: [target] })),
      updateLifecycle: vi.fn(() => pending), archiveProjectChats: vi.fn(() => pending),
    } as unknown as CanonicalChatClient;
    const onChatDeleted = vi.fn();
    const props = { client, projects: [alpha], active: true, onNewGlobalChat: vi.fn(), onCreateProject: vi.fn(),
      onNewProjectChat: vi.fn(), onSelectChat: vi.fn(), onCollapse: vi.fn(), onChatDeleted };
    const view = render(<WorkRail {...props} activeChatId={target.chat.id}/>);
    await screen.findAllByRole("button", { name: target.chat.title, exact: true });
    if (kind === "project") {
      fireEvent.contextMenu(screen.getByRole("button", { name: "Alpha", exact: true }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "Archive project chats" }));
      fireEvent.click(screen.getByRole("button", { name: "Archive chats", exact: true }));
      await waitFor(() => expect(client.archiveProjectChats).toHaveBeenCalledTimes(2));
    } else {
      fireEvent.keyDown(window, { key: "a", metaKey: true, shiftKey: true });
      await waitFor(() => expect(client.updateLifecycle).toHaveBeenCalledOnce());
    }
    view.rerender(<WorkRail {...props} activeChatId="chat_newer_selection"/>);
    await act(async () => {
      finish(kind === "project" ? { archived: [{ chatId: target.chat.id, revision: 2 }], archivedCount: 1, skippedCount: 0 }
        : { ...target, chat: { ...target.chat, lifecycle: "archived", revision: 2 } });
      await pending;
    });
    expect(onChatDeleted).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Undo", exact: true })).toBeTruthy();
  });

  it("marks a committed cohort without titles and reuses it during selection", async () => {
    const original = globalThis.performance;
    const mark = vi.fn();
    vi.stubGlobal("performance", { now: () => original.now(), mark, getEntriesByName: () => [], clearMarks: vi.fn() });
    try {
      const client = { list: vi.fn(async () => ({ items: [recent] })) } as unknown as CanonicalChatClient;
      const props = { client, projects: [] as Project[], active: true, onNewGlobalChat: vi.fn(),
        onCreateProject: vi.fn(), onNewProjectChat: vi.fn(), onSelectChat: vi.fn(), onCollapse: vi.fn() };
      const view = render(<WorkRail {...props} />);
      await screen.findByRole("button", { name: "Recent global" });
      const commits = () => mark.mock.calls.filter(([name]) => name === "matrix.chat.navigation.render-ready");
      expect(commits()).toEqual([["matrix.chat.navigation.render-ready", { detail: { rows: 1 } }]]);
      view.rerender(<WorkRail {...props} activeChatId="chat_recent" />);
      view.rerender(<WorkRail {...props} activeProjectSlug="alpha" />);
      view.rerender(<WorkRail {...props} active={false} />);
      view.rerender(<WorkRail {...props} />);
      expect(commits()).toHaveLength(1);
      expect(client.list).toHaveBeenCalledTimes(1);
      view.unmount();
    } finally {
      vi.stubGlobal("performance", original);
    }
  });

  it("opens Project deletion from the project context menu", async () => {
    setup();
    const project = await screen.findByRole("button", { name: "Alpha" });

    expect(screen.queryByRole("button", { name: "Delete Alpha project" })).toBeNull();
    expect(screen.getByRole("button", { name: "Actions for Alpha" })).toBeTruthy();
    fireEvent.contextMenu(project, { clientX: 100, clientY: 140 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete project" }));

    expect(await screen.findByRole("alertdialog", { name: "Delete project permanently?" })).toBeTruthy();
  });
});

it('centers native Search over the conversation while an inspector is open',()=>{
 const measure=vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockImplementation(function(){
  if(this.hasAttribute('data-surface-mode'))return new DOMRect(0,0,1512,982);
  if(this.getAttribute('aria-label')==='Chat navigation')return new DOMRect(0,0,240,982);
  if(this.getAttribute('aria-label')==='Chat inspector')return new DOMRect(1112,0,400,982);
  return new DOMRect();
 });
 try{setup(true);fireEvent.click(screen.getByRole('button',{name:'Search chats'}));expect(screen.getByRole('dialog',{name:'Search chats'}).style.left).toBe('676px');}finally{measure.mockRestore();}
});
