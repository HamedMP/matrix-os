import type { CanonicalChatRecord } from "@matrix-os/contracts";
import { Button, ConfirmDialog, Dialog, FLOAT_SURFACE, Icon, Input, Menu, MenuItem, MenuSeparator } from "@matrix-os/studio-ui";
import { ArchiveRestore, ChevronRight, Folder, FolderMinus, GitFork, Package, Paperclip, Pencil, PinOff, Plus, Trash2, Users } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { openAddProject } from "@/features/studio/AddProject";
import { useClient } from "@/platform/client";
import { notify } from "@/platform/notifications";
import { useWorkspace } from "@/platform/workspace";
import { chatErrorMessage, ChatRequestError, gatewayUrl } from "./api";
import { useChatProjects } from "./projects";
import { chatApi, dropRecord, putRecord, setDetail, useChatStore } from "./store";

/**
 * L10.1 Right-click a chat (3186:141825): Rename, Pin, Move to project ›, Fork, Share…, Archive,
 * Delete. One host is mounted app-wide (a feature overlay); the history panel, the chat header "…"
 * and any sidebar row open it with `openChatMenu`. Every action waits for the server before it
 * changes what is shown, and failures say so in one line.
 */
export interface ChatMenuTarget { slot: string; record: CanonicalChatRecord }
type Point = { x: number; y: number };
type Mode = "menu" | "rename" | "delete" | "share";

interface MenuState { target: ChatMenuTarget | null; point: Point; mode: Mode | null }
const useMenuStore = create<MenuState>(() => ({ target: null, point: { x: 0, y: 0 }, mode: null }));

/** Opens the chat menu at a point (a right-click, or under a "…" button). */
export function openChatMenu(target: ChatMenuTarget, point: Point) {
  useMenuStore.setState({ target, point, mode: "menu" });
}

/**
 * For the Studio sidebar: opens L10.1 for a chat session row (`row.id` is `chat:<chatId>`).
 * Returns false for rows that aren't chats, so the caller can show its own menu.
 */
export function openChatRowMenu(rowId: string, point: Point): boolean {
  if (!rowId.startsWith("chat:")) return false;
  const entry = useChatStore.getState().records[rowId.slice("chat:".length)];
  if (!entry) return false;
  openChatMenu({ slot: entry.slot, record: entry.record }, point);
  return true;
}

/** Opens the rename dialog directly (F2 on a focused chat row). */
export function renameChatDialog(target: ChatMenuTarget) {
  useMenuStore.setState({ target, mode: "rename" });
}

/** Asks to delete a chat (Delete / ⌘⌫ on a focused chat row). */
export function deleteChatDialog(target: ChatMenuTarget) {
  useMenuStore.setState({ target, mode: "delete" });
}

const close = () => useMenuStore.setState({ mode: null });

export function ChatMenuHost() {
  const target = useMenuStore((state) => state.target);
  const point = useMenuStore((state) => state.point);
  const mode = useMenuStore((state) => state.mode);
  if (!target) return null;
  return (
    <>
      {mode === "menu" ? <ChatMenuPopover target={target} point={point} /> : null}
      <RenameDialog target={target} open={mode === "rename"} />
      <DeleteDialog target={target} open={mode === "delete"} />
      <ShareDialog target={target} open={mode === "share"} />
    </>
  );
}

function syncTabs(chatId: string, patch: { title?: string }) {
  const state = useWorkspace.getState();
  for (const tab of state.tabs) if (tab.kind === "chat" && tab.params.chatId === chatId && patch.title) state.updateTab(tab.id, { title: patch.title });
}

function closeTabsFor(chatId: string) {
  const state = useWorkspace.getState();
  for (const tab of state.tabs.filter((candidate) => candidate.kind === "chat" && candidate.params.chatId === chatId)) state.closeTab(tab.id);
}

function failed(title: string, error: unknown) {
  console.warn("[chat] row action failed", error instanceof Error ? error.name : "UnknownError");
  notify({ tone: "error", title, body: chatErrorMessage(error) });
}

function ChatMenuPopover({ target, point }: { target: ChatMenuTarget; point: Point }) {
  const client = useClient();
  const anchor = useRef<HTMLSpanElement>(null);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const moveRow = useRef<HTMLDivElement>(null);
  const [flipLeft, setFlipLeft] = useState(false);
  // The submenu opens to the right unless that would leave the window (a menu near the right edge).
  const showProjects = (open: boolean) => {
    if (open) setFlipLeft((moveRow.current?.getBoundingClientRect().right ?? 0) + 212 > window.innerWidth);
    setProjectsOpen(open);
  };
  const projects = useChatProjects(target.slot);
  const { record, slot } = target;
  const api = chatApi(client, slot);
  const pinned = record.chat.userState?.pinned === true;
  const archived = record.chat.lifecycle === "archived";

  const run = async (title: string, action: () => Promise<CanonicalChatRecord>) => {
    close();
    try {
      putRecord(slot, await action());
    } catch (error: unknown) {
      failed(title, error);
    }
  };

  const fork = async () => {
    close();
    try {
      const result = await api.fork(record.chat.id);
      setDetail(slot, { record: result.record, messages: [], turns: [], runs: [], activities: [] });
      useWorkspace.getState().openTab({ kind: "chat", title: result.record.chat.title, computer: slot, params: { chatId: result.record.chat.id } });
      notify({ tone: "success", title: "Forked", body: `${result.copiedMessages} messages copied.` });
    } catch (error: unknown) {
      failed("Couldn't fork", error);
    }
  };

  return (
    <>
      <span ref={anchor} aria-hidden className="pointer-events-none fixed size-px" style={{ left: point.x, top: point.y }} />
      {/* Figma L10.1: 220 wide; Pin is a paperclip, Share people, Archive a box. */}
      <Menu anchor={anchor} open onClose={close} label={`${record.chat.title} actions`} width={220}>
        <MenuItem icon={Pencil} shortcut="F2" onSelect={() => useMenuStore.setState({ mode: "rename" })}>Rename</MenuItem>
        <MenuItem icon={pinned ? PinOff : Paperclip} onSelect={() => void run(pinned ? "Couldn't unpin" : "Couldn't pin", () => api.setPinned(record.chat.id, !pinned))}>
          {pinned ? "Unpin" : "Pin"}
        </MenuItem>
        <div
          ref={moveRow}
          className="relative"
          onMouseEnter={() => showProjects(true)}
          onMouseLeave={() => showProjects(false)}
          onKeyDown={(event) => {
            if (event.key === "ArrowRight" || event.key === "ArrowLeft") { event.preventDefault(); event.stopPropagation(); showProjects(event.key === (flipLeft ? "ArrowLeft" : "ArrowRight")); }
          }}
        >
          <MenuItem
            icon={Folder}
            selected={projectsOpen}
            trail={<Icon icon={ChevronRight} size={12} className="shrink-0 text-text-faint" />}
            onSelect={() => showProjects(!projectsOpen)}
          >
            Move to project
          </MenuItem>
          {projectsOpen ? (
            <div role="menu" aria-label="Move to project" className={`absolute top-[-5px] w-[200px] ${flipLeft ? "right-full mr-1.5" : "left-full ml-1.5"} ${FLOAT_SURFACE}`}>
              {projects.length === 0 ? <div className="type-small px-2 py-1.5 text-text-muted">No projects on this computer</div> : null}
              {projects.map((project) => (
                <MenuItem key={project.id} icon={Folder} selected={record.projectId === project.id}
                  onSelect={() => void run("Couldn't move the chat", () => api.setProject(record.chat.id, project.id, record.chat.revision))}>
                  {project.name}
                </MenuItem>
              ))}
              <MenuSeparator />
              {record.projectId ? (
                <MenuItem icon={FolderMinus} onSelect={() => void run("Couldn't move the chat", () => api.setProject(record.chat.id, null, record.chat.revision))}>No project</MenuItem>
              ) : null}
              <MenuItem icon={Plus} onSelect={() => { close(); openAddProject(slot); }}>New project…</MenuItem>
            </div>
          ) : null}
        </div>
        <MenuItem icon={GitFork} onSelect={() => void fork()}>Fork</MenuItem>
        <MenuItem icon={Users} onSelect={() => useMenuStore.setState({ mode: "share" })}>Share…</MenuItem>
        <MenuSeparator />
        {archived ? (
          <MenuItem icon={ArchiveRestore} onSelect={() => void run("Couldn't restore", () => api.setLifecycle(record.chat.id, "active", record.chat.revision))}>Restore</MenuItem>
        ) : (
          <MenuItem icon={Package} onSelect={() => void run("Couldn't archive", () => api.setLifecycle(record.chat.id, "archived", record.chat.revision))}>Archive</MenuItem>
        )}
        <MenuItem icon={Trash2} destructive shortcut="⌫" onSelect={() => useMenuStore.setState({ mode: "delete" })}>Delete</MenuItem>
      </Menu>
    </>
  );
}

function RenameDialog({ target, open }: { target: ChatMenuTarget; open: boolean }) {
  const client = useClient();
  const [title, setTitle] = useState(target.record.chat.title);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) setTitle(target.record.chat.title); }, [open, target.record.chat.title]);
  const save = async () => {
    const next = title.trim().slice(0, 160);
    if (!next || next === target.record.chat.title) { close(); return; }
    setBusy(true);
    try {
      const record = await chatApi(client, target.slot).rename(target.record.chat.id, next, target.record.chat.titleVersion ?? 0);
      putRecord(target.slot, record);
      syncTabs(record.chat.id, { title: record.chat.title });
      close();
    } catch (error: unknown) {
      failed(error instanceof ChatRequestError && error.status === 409 ? "Renamed somewhere else. Try again." : "Couldn't rename", error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      title="Rename chat"
      footer={(
        <>
          <Button variant="ghost" onClick={close}>Cancel</Button>
          <Button variant="primary" disabled={busy || !title.trim()} onClick={() => void save()}>Rename</Button>
        </>
      )}
    >
      <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <Input data-autofocus aria-label="Chat name" value={title} maxLength={160} onChange={(event) => setTitle(event.target.value)} className="w-full" />
      </form>
    </Dialog>
  );
}

function DeleteDialog({ target, open }: { target: ChatMenuTarget; open: boolean }) {
  const client = useClient();
  const confirm = async () => {
    close();
    const api = chatApi(client, target.slot);
    try {
      // The server deletes archived chats only, at the revision the user saw.
      let record = target.record;
      if (record.chat.lifecycle !== "archived") record = await api.setLifecycle(record.chat.id, "archived", record.chat.revision);
      await api.deleteArchived(record.chat.id, record.chat.revision);
      closeTabsFor(record.chat.id);
      dropRecord(target.slot, record.chat.id);
      notify({ tone: "success", title: "Chat deleted" });
    } catch (error: unknown) {
      failed("Couldn't delete", error);
    }
  };
  return (
    <ConfirmDialog
      open={open}
      title={`Delete “${target.record.chat.title}”?`}
      description="The chat and its messages are removed from this computer. This can't be undone."
      confirmLabel="Delete"
      onConfirm={() => void confirm()}
      onCancel={close}
    />
  );
}

function ShareDialog({ target, open }: { target: ChatMenuTarget; open: boolean }) {
  const client = useClient();
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    if (!open) return;
    setCount(null);
    let live = true;
    chatApi(client, target.slot).sharePreview(target.record.chat.id).then(
      (preview) => { if (live) setCount(preview.messages.length); },
      (error: unknown) => { if (live) { close(); failed("Sharing is unavailable", error); } },
    );
    return () => { live = false; };
  }, [client, open, target]);
  const confirm = async () => {
    close();
    const api = chatApi(client, target.slot);
    try {
      const preview = await api.sharePreview(target.record.chat.id);
      const created = await api.shareCreate(target.record.chat.id, preview.revision, preview.fingerprint);
      const origin = /^https?:$/.test(location.protocol) ? location.origin : "";
      const link = `${origin}${gatewayUrl(await api.base(), `/api/share/chats/${created.token}`)}`;
      await navigator.clipboard.writeText(link);
      notify({ tone: "success", title: "Link copied", body: "Anyone with the link can read this snapshot." });
    } catch (error: unknown) {
      failed("Couldn't share", error);
    }
  };
  return (
    <ConfirmDialog
      open={open}
      destructive={false}
      title="Share a read-only link?"
      description={count === null ? "Checking what would be shared…" : `${count} ${count === 1 ? "message" : "messages"}. Attachments and tool output stay private.`}
      confirmLabel="Copy link"
      onConfirm={() => void confirm()}
      onCancel={close}
    />
  );
}
