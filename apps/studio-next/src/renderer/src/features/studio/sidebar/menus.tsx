import { AppWindow, Bookmark, CircleDot, Columns2, Copy, ExternalLink, FolderOpen, FolderPlus, Layers, GitBranch, Monitor, MessageSquare, Pencil, Plus, SquareTerminal, Trash2, X } from "lucide-react";
import { useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useClient } from "@/platform/client";
import { shellContext } from "@/platform/shell-context";
import { formatKeys, IS_MAC } from "@/platform/keys";
import { Menu, MenuItem, MenuLabel, MenuSeparator } from "@matrix-os/studio-ui";
import { openChatRowMenu } from "@/features/chat/menu";
import { openAddProject } from "../AddProject";
import { launch } from "../LaunchPicker";
import { useSidebarConfig, GROUP_BY, type GroupBy } from "./config";
import { canRename, closeItem, copyItemId, moveItem, newTerminalIn, openItem, openScope, splitItem, targetOf } from "./actions";
import type { SbComputer, SbItem, SbProject, SbSpace, SidebarData } from "./model";
import { SpaceSquare } from "./rows";
import { deleteSpace, recolorSpace, SPACE_COLORS, useLocalSpaces } from "./spaces";
import { useSidebarUi } from "./ui-state";

/**
 * Sidebar menus (Figma 95.10 right-click, 95.11 ⋯): a terminal or agent row; a space, computer,
 * project or folder (open in a tab, open pinned, new terminal here, rename, colour, delete); and
 * the Group by switcher (95.1b). Only actions that work are listed.
 */

export type At = { x: number; y: number } | { anchor: HTMLElement };

function Anchored({ at, label, title, onClose, width = 232, children }: { at: At; label: string; title?: string; onClose(): void; width?: number; children: ReactNode }) {
  const point = useRef<HTMLSpanElement>(null);
  const element = useRef<HTMLElement | null>("anchor" in at ? at.anchor : null);
  const anchor = "anchor" in at ? element : point;
  return (
    <>
      {"anchor" in at ? null : createPortal(<span ref={point} aria-hidden className="pointer-events-none fixed size-0" style={{ left: at.x, top: at.y }} />, document.body)}
      <Menu anchor={anchor} open onClose={onClose} label={label} {...(title ? { title } : {})} width={width}>{children}</Menu>
    </>
  );
}

export function ItemMenu({ item, data, at, onClose }: { item: SbItem; data: SidebarData; at: At; onClose(): void }) {
  const client = useClient();
  const ctx = () => shellContext(client);
  const run = (action: () => void) => () => { onClose(); action(); };
  const terminal = targetOf(item) !== null;
  const local = data.spaces.filter((space) => space.local && space.computer === item.computer && space.id !== item.space);
  const inLocal = data.spaces.find((space) => space.id === item.space && space.local);
  return (
    <Anchored at={at} label="Row" title={item.title} onClose={onClose}>
      <MenuItem icon={AppWindow} shortcut="↵" onSelect={run(() => openItem(ctx(), item))}>Open in a tab</MenuItem>
      {terminal ? <MenuItem icon={Columns2} onSelect={run(() => splitItem(ctx(), item))}>Open in split</MenuItem> : null}
      {canRename(item) ? <MenuItem icon={Pencil} shortcut="F2" onSelect={run(() => useSidebarUi.getState().setRenaming(item.key))}>Rename</MenuItem> : null}
      <MenuItem icon={Copy} onSelect={run(() => void copyItemId(ctx(), item))}>Copy ID</MenuItem>
      {local.length || inLocal ? (
        <>
          <MenuSeparator />
          <MenuLabel>Move to space</MenuLabel>
          {local.slice(0, 8).map((space) => (
            <MenuItem key={space.id} lead={<SpaceSquare color={space.color} />} onSelect={run(() => moveItem(item, space.id))}>{space.name}</MenuItem>
          ))}
          {inLocal ? <MenuItem icon={Layers} onSelect={run(() => moveItem(item, null))}>Back to its folder's space</MenuItem> : null}
        </>
      ) : null}
      {item.folder ? (
        <MenuItem icon={FolderOpen} onSelect={run(() => void navigator.clipboard.writeText(item.folder!).then(
          () => ctx().notify({ id: "sidebar-folder", tone: "success", title: "Folder copied", body: item.folder! }),
          (error: unknown) => console.warn("[studio] copy folder failed", error instanceof Error ? error.name : "unknown"),
        ))}>Copy folder</MenuItem>
      ) : null}
      {terminal ? (
        <>
          <MenuSeparator />
          <MenuItem icon={X} destructive onSelect={run(() => void closeItem(ctx(), item))}>Close terminal</MenuItem>
        </>
      ) : null}
    </Anchored>
  );
}

/** A chat row keeps the chat feature's own menu (L10.1). */
export function openChatMenu(item: SbItem, point: { x: number; y: number }): boolean {
  return item.kind === "chat" && openChatRowMenu(item.key, point);
}

type ScopeTarget =
  | { kind: "space"; space: SbSpace; computer: SbComputer | undefined; project: { id: string; cwd: string } | null }
  | { kind: "computer"; computer: SbComputer }
  | { kind: "project"; project: SbProject; computer: SbComputer | undefined; ref: { id: string; cwd: string } | null }
  | { kind: "folder"; id: string; label: string; computer: string };

export function ScopeMenu({ target, at, onClose }: { target: ScopeTarget; at: At; onClose(): void }) {
  const client = useClient();
  const ctx = () => shellContext(client);
  const run = (action: () => void) => () => { onClose(); action(); };
  const open = (pinned: boolean) => {
    if (target.kind === "space") openScope(ctx(), { kind: "space", id: target.space.id }, target.space.name, target.space.computer, pinned, target.space.color);
    else if (target.kind === "computer") openScope(ctx(), { kind: "computer", id: target.computer.slot }, target.computer.label, target.computer.slot, pinned);
    else if (target.kind === "project") openScope(ctx(), { kind: "project", id: target.project.id }, target.project.name, target.project.computer, pinned);
    else openScope(ctx(), { kind: "folder", id: target.id }, target.label, target.computer, pinned);
  };
  const title = target.kind === "space" ? `${target.space.name} · space on ${target.computer?.label ?? "this computer"}`
    : target.kind === "computer" ? target.computer.label
    : target.kind === "project" ? `${target.project.name} · project on ${target.computer?.label ?? "this computer"}`
    : target.label;
  return (
    <Anchored at={at} label="Scope" title={title} onClose={onClose}>
      <MenuItem icon={ExternalLink} onSelect={run(() => open(false))}>Open in new tab</MenuItem>
      <MenuItem icon={Bookmark} onSelect={run(() => open(true))}>Open in pinned tab</MenuItem>
      <MenuSeparator />
      {target.kind === "space" ? (
        <>
          <MenuItem icon={Plus} onSelect={run(() => void newTerminalIn(ctx(), target.space, target.project))}>New terminal here</MenuItem>
          <MenuItem icon={Pencil} shortcut="F2" onSelect={run(() => useSidebarUi.getState().setRenaming(`space:${target.space.id}`))}>Rename</MenuItem>
          <div role="group" aria-label="Colour" className="flex items-center gap-1.5 px-2 py-1.5">
            <span className="type-small min-w-0 flex-1 text-text-primary">Color</span>
            {SPACE_COLORS.map((color) => (
              <button
                key={color}
                type="button"
                aria-label={color}
                aria-pressed={target.space.color === color}
                onClick={run(() => useLocalSpaces.getState().apply((doc) => recolorSpace(doc, target.space.id, color)))}
                className="flex size-[18px] items-center justify-center rounded-[4px] hover:bg-sidebar-hover aria-pressed:bg-sidebar-selected"
              >
                <SpaceSquare color={color} />
              </button>
            ))}
          </div>
          {target.space.local ? (
            <>
              <MenuSeparator />
              <MenuItem icon={Trash2} destructive onSelect={run(() => useLocalSpaces.getState().apply((doc) => deleteSpace(doc, target.space.id)))}>Delete space</MenuItem>
            </>
          ) : null}
        </>
      ) : null}
      {target.kind === "computer" ? (
        <>
          <MenuItem icon={SquareTerminal} shortcut={formatKeys("mod+t", IS_MAC)} onSelect={run(() => launch(client, { kind: "terminal", computer: target.computer.slot, project: null, split: false }))}>New terminal</MenuItem>
          <MenuItem icon={MessageSquare} onSelect={run(() => launch(client, { kind: "chat", computer: target.computer.slot, project: null, split: false }))}>New chat</MenuItem>
          <MenuItem icon={Plus} onSelect={run(() => useSidebarUi.getState().setCreatingSpace(target.computer.slot))}>New space</MenuItem>
          {target.computer.kind !== "this-mac" ? <MenuItem icon={FolderPlus} onSelect={run(() => openAddProject(target.computer.slot))}>Add project…</MenuItem> : null}
        </>
      ) : null}
      {target.kind === "project" && target.ref ? (
        <>
          <MenuItem icon={SquareTerminal} onSelect={run(() => launch(client, { kind: "terminal", computer: target.project.computer, project: target.ref, split: false }))}>New terminal here</MenuItem>
          <MenuItem icon={MessageSquare} onSelect={run(() => launch(client, { kind: "chat", computer: target.project.computer, project: target.ref, split: false }))}>New chat here</MenuItem>
        </>
      ) : null}
      {target.kind === "folder" ? <MenuItem icon={SquareTerminal} onSelect={run(() => launch(client, { kind: "terminal", computer: target.computer, project: null, split: false }))}>New terminal</MenuItem> : null}
    </Anchored>
  );
}

export const GROUP_ICON = { space: Layers, computer: Monitor, project: GitBranch, folder: FolderOpen, status: CircleDot } as const;
export const GROUP_LABEL: Record<GroupBy, string> = { space: "Space", computer: "Computer", project: "Project", folder: "Folder", status: "Status" };

/** Figma 97.2 Group by menu: the lens, then "Then by" (status or nothing), then the layout (97.2 live list or 95.16 spaces pane). */
export function GroupByMenu({ at, onClose }: { at: At; onClose(): void }) {
  const config = useSidebarConfig((state) => state.config);
  const patch = (value: Parameters<ReturnType<typeof useSidebarConfig.getState>["patch"]>[0]) => () => { onClose(); useSidebarConfig.getState().patch(value); };
  return (
    <Anchored at={at} label="Group by" onClose={onClose} width={232}>
      <MenuLabel>Group by</MenuLabel>
      {GROUP_BY.map((id) => (
        <MenuItem key={id} icon={GROUP_ICON[id]} checked={config.groupBy === id} onSelect={patch({ groupBy: id })}>{GROUP_LABEL[id]}</MenuItem>
      ))}
      <MenuSeparator />
      <MenuLabel>Then by</MenuLabel>
      <MenuItem checked={config.thenBy === "status" && config.groupBy !== "status"} disabled={config.groupBy === "status"} onSelect={patch({ thenBy: "status" })}>Status: Needs you · Running · Idle · Done</MenuItem>
      <MenuItem checked={config.thenBy === "none" || config.groupBy === "status"} onSelect={patch({ thenBy: "none" })}>Nothing</MenuItem>
      <MenuSeparator />
      <MenuLabel>Layout</MenuLabel>
      <MenuItem checked={config.layout === "lenses"} onSelect={patch({ layout: "lenses" })}>One live list</MenuItem>
      <MenuItem checked={config.layout === "scopes"} onSelect={patch({ layout: "scopes", groupBy: "space" })}>Spaces pane and its list</MenuItem>
    </Anchored>
  );
}
