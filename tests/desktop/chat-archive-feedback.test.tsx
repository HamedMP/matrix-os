// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkRail } from "@desktop/renderer/src/features/work/WorkRail";
import DesktopAppDrawer from "@desktop/renderer/src/features/desktop-shell/DesktopAppDrawer";
import { WorkArchiveProvider, WorkArchiveOutlet } from "@desktop/renderer/src/features/work/WorkSurfaceRuntime";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import type { CanonicalChatClient } from "@desktop/renderer/src/lib/canonical-chat-client";
import type { CanonicalChatRecord } from "@matrix-os/contracts";
import { renderRailFixture as render } from "./work-rail-client-fixture";
import { createCanonicalChatFixture } from "../contracts/fixtures/canonical-chat";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const initialConnection = useConnection.getState();
const original = createCanonicalChatFixture("completed").snapshot;
const record: CanonicalChatRecord = { ...original, chat: { ...original.chat, id: "chat_archive_undo", title: "Archive feedback", lifecycle: "active", revision: 1 }, activeRun: undefined };
const actions = { onNewGlobalChat: vi.fn(), onCreateProject: vi.fn(), onNewProjectChat: vi.fn(), onSelectChat: vi.fn(), onCollapse: vi.fn() };
beforeEach(() => {
  useConnection.setState({ status: "signed-in", userId: "archive-feedback", platformHost: "https://platform.test", runtimeSlot: "primary", organizationStatus: "none" });
  localStorage.setItem('matrix-chat-rail-disclosure:["https://platform.test","archive-feedback","primary"]', '{"done":true}');
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(() => { cleanup(); useConnection.setState(initialConnection); localStorage.clear(); vi.useRealTimers(); vi.restoreAllMocks(); });

async function setup() {
  let current = record;
  const updateLifecycle = vi.fn(async (_id: string, input: { lifecycle: "active" | "archived" }) => {
    current = { ...current, chat: { ...current.chat, lifecycle: input.lifecycle, revision: current.chat.revision + 1 } };
    return current;
  });
  const client = { list: vi.fn(async () => ({ items: current.chat.lifecycle === "active" ? [current] : [] })), updateLifecycle } as unknown as CanonicalChatClient;
  const view = render(<div data-chat-notification-host data-surface-mode="window" style={{ position: "relative", width: 700, height: 500 }}>
    <WorkRail client={client} projects={[]} active activeChatId={record.chat.id} {...actions}/>
    <textarea aria-label="Chat draft"/>
  </div>);
  await screen.findByRole("button", { name: "Archive feedback" });
  fireEvent.keyDown(window, { key: "a", metaKey: true, shiftKey: true });
  await screen.findByRole("button", { name: "View archived" });
  return { ...view, client, updateLifecycle };
}

it("anchors the archive notice inside its Chat window, outside the clipped sidebar", async () => {
  const css = await readFile(resolve(__dirname, "../../packages/ui/src/chat/desktop-chat.css"), "utf8");
  const { container } = await setup();
  render(<style>{css}</style>);
  const notice = screen.getByRole("button", { name: "View archived" }).closest('[role="status"]')!;
  expect(notice.parentElement).toBe(container.querySelector("[data-chat-notification-host]"));
  expect(screen.getByRole("navigation", { name: "Chat navigation" }).contains(notice)).toBe(false);
  expect(getComputedStyle(notice).position).toBe("absolute");
});

it("opens the archive screen from the collapsed category immediately below Done", async () => {
  const client = { list: vi.fn(async()=>({items:[]})) } as unknown as CanonicalChatClient;
  render(<WorkArchiveProvider><div data-chat-notification-host>
    <WorkRail client={client} projects={[]} active {...actions}/>
    <WorkArchiveOutlet client={client} projects={[]}><p>Main chat</p></WorkArchiveOutlet>
  </div></WorkArchiveProvider>);
  const link = await screen.findByRole("button",{name:"Archived",exact:true});
  expect(link.closest('[data-testid="work-rail-scroll"]')).not.toBeNull();
  expect(link.getAttribute("aria-expanded")).toBe("false");
  expect(link.closest("section")?.previousElementSibling?.querySelector('button')?.getAttribute("aria-label")).toBe("Done");
  expect(screen.queryByRole("button",{name:"View archived"})).toBeNull();
  fireEvent.click(link);
  expect(await screen.findByRole("heading",{name:"Archived chats"})).toBeTruthy();
  expect(link.getAttribute("aria-current")).toBe("page");
  expect(link.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("dialog",{name:"Search chats"})).toBeNull();
});

it.each(["Control", "Meta"])("confirms %s-Z before restoring the archived chat", async modifier => {
  const { updateLifecycle } = await setup();
  const shortcut = { key: "z", ctrlKey: modifier === "Control", metaKey: modifier === "Meta" };
  fireEvent.keyDown(window, shortcut);
  const dialog = await screen.findByRole("dialog", { name: "Undo archive?" });
  expect(within(dialog).getByText(/Archive feedback/)).toBeTruthy();
  expect(updateLifecycle).toHaveBeenCalledTimes(1);
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog", { name: "Undo archive?" })).toBeNull();
  expect(updateLifecycle).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(window, shortcut);
  fireEvent.click(within(await screen.findByRole("dialog", { name: "Undo archive?" })).getByRole("button", { name: "Undo archive" }));
  await waitFor(() => expect(updateLifecycle).toHaveBeenLastCalledWith(record.chat.id, { baseRevision: 2, lifecycle: "active" }));
  expect(await screen.findByRole("button", { name: "Archive feedback" })).toBeTruthy();
});

it.each(["keyboard", "page"])("removes a %s-restored chat from the already-open archive screen without leaving a stale keyboard target", async source => {
  let current = record;
  const client = {
    list: vi.fn(async (query: { lifecycle?: string }) => ({ items: current.chat.lifecycle === (query.lifecycle ?? "active") ? [current] : [] })),
    updateLifecycle: vi.fn(async (_id: string, input: { lifecycle: "active" | "archived" }) => {
      current = { ...current, chat: { ...current.chat, lifecycle: input.lifecycle, revision: current.chat.revision + 1 } };
      return current;
    }),
  } as unknown as CanonicalChatClient;
  render(<WorkArchiveProvider><div data-chat-notification-host>
    <WorkRail client={client} projects={[]} active activeChatId={record.chat.id} {...actions}/>
    <WorkArchiveOutlet client={client} projects={[]}><p>Main chat</p></WorkArchiveOutlet>
  </div></WorkArchiveProvider>);
  await screen.findByRole("button", { name: "Archive feedback" });
  fireEvent.keyDown(window, { key: "a", metaKey: true, shiftKey: true });
  await screen.findByRole("button", { name: "View archived" });
  fireEvent.click(screen.getByRole("button", { name: "Archived", exact: true }));
  await screen.findByRole("checkbox", { name: "Select Archive feedback" });
  if (source === "keyboard") {
    fireEvent.keyDown(window, { key: "z", metaKey: true });
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Undo archive?" })).getByRole("button", { name: "Undo archive" }));
  } else fireEvent.click(screen.getByRole("button", { name: "Restore Archive feedback" }));
  await waitFor(() => expect(screen.queryByRole("checkbox", { name: "Select Archive feedback" })).toBeNull());
  expect(screen.getByRole("heading", { name: "Archived chats" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Archive feedback" })).toBeTruthy();
  fireEvent.keyDown(window, { key: "z", metaKey: true });
  expect(screen.queryByRole("dialog", { name: "Undo archive?" })).toBeNull();
});

it("allows archive Undo with the real closed app drawer mounted, but leaves an open drawer in control", async () => {
  await setup();
  const props = { tabs: [], surfaces: {}, onClose: vi.fn(), onActivate: vi.fn(), onCloseTab: vi.fn() };
  const drawer = render(<DesktopAppDrawer open={false} {...props}/>);
  fireEvent.keyDown(window, { key: "z", metaKey: true });
  const dialog = await screen.findByRole("dialog", { name: "Undo archive?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  drawer.rerender(<DesktopAppDrawer open {...props}/>);
  fireEvent.keyDown(window, { key: "z", metaKey: true });
  expect(screen.queryByRole("dialog", { name: "Undo archive?" })).toBeNull();
});

it("retains keyboard Undo after the notice fades and does not expire an open confirmation", async () => {
  const timer = vi.spyOn(window, "setTimeout");
  const { updateLifecycle } = await setup();
  const expire = timer.mock.calls.find(([, delay]) => delay === 6000)?.[0];
  expect(typeof expire).toBe("function");
  await act(async () => { if (typeof expire === "function") expire(); });
  expect(screen.queryByRole("button", { name: "View archived" })).toBeNull();
  fireEvent.keyDown(window, { key: "z", metaKey: true });
  const dialog = await screen.findByRole("dialog", { name: "Undo archive?" });
  await act(async () => { if (typeof expire === "function") expire(); });
  expect(screen.getByRole("dialog", { name: "Undo archive?" })).toBe(dialog);
  expect(updateLifecycle).toHaveBeenCalledTimes(1);
});

it.each([
  { key: "z", metaKey: true, shiftKey: true },
  { key: "z", ctrlKey: true, altKey: true },
  { key: "z", metaKey: true, repeat: true },
])("preserves redo and unrelated shortcuts: %j", async shortcut => {
  const { updateLifecycle } = await setup();
  fireEvent.keyDown(window, shortcut);
  expect(screen.queryByRole("dialog", { name: "Undo archive?" })).toBeNull();
  expect(updateLifecycle).toHaveBeenCalledTimes(1);
});

it("leaves typing Undo alone and prevents a restore after an account switch", async () => {
  const { updateLifecycle } = await setup();
  const draft = screen.getByRole("textbox", { name: "Chat draft" });
  draft.focus();
  expect(fireEvent.keyDown(draft, { key: "z", metaKey: true })).toBe(true);
  expect(screen.queryByRole("dialog", { name: "Undo archive?" })).toBeNull();
  draft.blur();
  fireEvent.keyDown(window, { key: "z", metaKey: true });
  await screen.findByRole("dialog", { name: "Undo archive?" });
  act(() => useConnection.setState({ userId: "another-owner" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Undo archive?" })).toBeNull());
  expect(updateLifecycle).toHaveBeenCalledTimes(1);
});

it("keeps a failed restore available to retry and submits only once while pending", async () => {
  const { updateLifecycle } = await setup();
  updateLifecycle.mockRejectedValueOnce(new Error("SyntheticOffline"));
  fireEvent.keyDown(window, { key: "z", ctrlKey: true });
  fireEvent.click(await screen.findByRole("button", { name: "Undo archive", exact: true }));
  const dialog = await screen.findByRole("dialog", { name: "Undo archive?" });
  expect(await within(dialog).findByRole("alert")).toBeTruthy();
  let finish!: (value: CanonicalChatRecord) => void;
  updateLifecycle.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const confirm = within(dialog).getByRole("button", { name: "Undo archive", exact: true });
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  expect(updateLifecycle).toHaveBeenCalledTimes(3);
  expect((within(dialog).getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => finish({ ...record, chat: { ...record.chat, revision: 3 } }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Undo archive?" })).toBeNull());
});

it("offers Undo on the new draft after archiving the selected chat", async () => {
  const { client, rerender } = await setup();
  rerender(<div data-chat-notification-host><WorkRail client={client} projects={[]} active {...actions}/></div>);
  fireEvent.keyDown(window, { key: "z", metaKey: true });
  expect(await screen.findByRole("dialog", { name: "Undo archive?" })).toBeTruthy();
});

async function archiveProject() {
  const project = { id: "project_design", slug: "project_design", name: "Design", kind: "folder" as const };
  const rows = [record, { ...record, chat: { ...record.chat, id: "chat_second", title: "Second chat" } }]
    .map(row => ({ ...row, projectId: project.id }));
  const restored: CanonicalChatRecord[] = [];
  let archived = false;
  const updateLifecycle = vi.fn(async (id: string) => {
    const row = rows.find(row => row.chat.id === id)!;
    restored.push(row);
    return row;
  });
  const client = { list: vi.fn(async () => ({ items: archived ? restored : rows })), updateLifecycle,
    archiveProjectChats: vi.fn(async () => { archived = true; return {
      archived: rows.map(row => ({chatId:row.chat.id,revision:2})), archivedCount: 2, skippedCount: 0,
    }; }),
  } as unknown as CanonicalChatClient;
  render(<div data-chat-notification-host><WorkRail client={client} projects={[project]} active {...actions}/></div>);
  fireEvent.contextMenu(await screen.findByRole("button",{name:"Design",exact:true}));
  fireEvent.click(await screen.findByRole("menuitem",{name:"Archive project chats"}));
  fireEvent.click(screen.getByRole("button",{name:"Archive chats",exact:true}));
  await screen.findByText("Archived 2 chats in Design");
  return {updateLifecycle, archiveProjectChats: vi.mocked(client.archiveProjectChats)};
}

it("retries only the uncompleted chats after a partial project restore", async () => {
  const {updateLifecycle} = await archiveProject();
  updateLifecycle.mockResolvedValueOnce(record).mockRejectedValueOnce(new Error("SyntheticOffline"));
  fireEvent.keyDown(window,{key:"z",ctrlKey:true});
  expect((await screen.findByRole("dialog",{name:"Undo archive?"})).textContent).toContain("Restore 2 archived chats");
  fireEvent.click(screen.getByRole("button",{name:"Undo archive",exact:true}));
  await waitFor(() => expect(updateLifecycle).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.queryByRole("dialog",{name:"Undo archive?"})).toBeNull());
  fireEvent.keyDown(window,{key:"z",ctrlKey:true});
  fireEvent.click(await screen.findByRole("button",{name:"Undo archive",exact:true}));
  await waitFor(() => expect(updateLifecycle).toHaveBeenCalledTimes(3));
  expect(updateLifecycle.mock.calls.map(([id])=>id)).toEqual([record.chat.id,"chat_second","chat_second"]);
});

it("stops a project Undo before the next request if the account changes", async () => {
  const {updateLifecycle} = await archiveProject();
  let finish!: (value: CanonicalChatRecord)=>void;
  updateLifecycle.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
  fireEvent.keyDown(window,{key:"z",ctrlKey:true});
  fireEvent.click(await screen.findByRole("button",{name:"Undo archive",exact:true}));
  await waitFor(()=>expect(updateLifecycle).toHaveBeenCalledOnce());
  act(()=>useConnection.setState({userId:"another-owner"}));
  await act(async()=>finish(record));
  expect(updateLifecycle).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog",{name:"Undo archive?"})).toBeNull();
});

it("replaces an older project archive when a separate archive action completes", async () => {
  const timer = vi.spyOn(window,"setTimeout");
  const {updateLifecycle,archiveProjectChats} = await archiveProject();
  const expire = timer.mock.calls.find(([,delay])=>delay===6000)?.[0];
  await act(async()=>{if(typeof expire==="function")expire();});
  archiveProjectChats.mockResolvedValueOnce({archived:[{chatId:"chat_new_batch",revision:2}],archivedCount:1,skippedCount:0});
  fireEvent.contextMenu(screen.getByRole("button",{name:"Design",exact:true}));
  fireEvent.click(await screen.findByRole("menuitem",{name:"Archive project chats"}));
  fireEvent.click(screen.getByRole("button",{name:"Archive chats",exact:true}));
  await screen.findByText("Archived 1 chats in Design");
  updateLifecycle.mockResolvedValueOnce({...record,chat:{...record.chat,id:"chat_new_batch"}});
  fireEvent.keyDown(window,{key:"z",ctrlKey:true});
  fireEvent.click(await screen.findByRole("button",{name:"Undo archive",exact:true}));
  await waitFor(()=>expect(updateLifecycle).toHaveBeenCalledOnce());
  expect(updateLifecycle).toHaveBeenCalledWith("chat_new_batch",{baseRevision:2,lifecycle:"active"});
});
