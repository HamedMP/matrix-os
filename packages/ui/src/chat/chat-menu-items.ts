import type { ChatContextMenuAction } from "./ChatContextMenu.js";

/**
 * Chat menus in Figma order (spec 2783 R12, R16), as pure builders shared by Web, Electron and WS-17.
 * - Row (L10.1): Rename, Pin, Move to project ›, Fork, Share…, Archive, Delete.
 * - Header (L12.3): Rename, Pin, Remember this chat, Share…, Archive, Delete.
 * An item whose capability is absent (no handler) is hidden, never shown disabled. Mark as read/unread is kept
 * from the existing menus, right after the place group, so no shipped action disappears.
 */
export interface ChatMenuHandlers {
  pinned: boolean;
  /** A run is active: moving, archiving and deleting wait for it. */
  busy?: boolean;
  onRename?: () => void;
  onPin?: () => void;
  moveItems?: ChatContextMenuAction[];
  readLabel?: "Mark as read" | "Mark as unread";
  onToggleRead?: () => void;
  onFork?: () => void;
  onShare?: () => void;
  onArchive?: () => void;
  onDelete?: () => void;
  /** Header only: the "Remember this chat" switch; label reflects the current state. */
  rememberChat?: { on: boolean; onToggle: () => void };
}

export type ChatMenuKind = "row" | "header";

export function chatMenuItems(kind: ChatMenuKind, handlers: ChatMenuHandlers): ChatContextMenuAction[] {
  const { busy = false } = handlers;
  const items: ChatContextMenuAction[] = [];
  if (handlers.onRename) items.push({ label: "Rename", onSelect: handlers.onRename });
  if (handlers.onPin) items.push({ label: handlers.pinned ? "Unpin" : "Pin", onSelect: handlers.onPin });
  if (kind === "row" && handlers.moveItems) items.push({ label: "Move to project", disabled: busy, children: handlers.moveItems });
  if (handlers.onToggleRead && handlers.readLabel) items.push({ label: handlers.readLabel, onSelect: handlers.onToggleRead });
  if (kind === "row" && handlers.onFork) items.push({ label: "Fork", onSelect: handlers.onFork });
  if (kind === "header" && handlers.rememberChat) {
    items.push({ label: handlers.rememberChat.on ? "Remember this chat · On" : "Remember this chat · Off", onSelect: handlers.rememberChat.onToggle });
  }
  if (handlers.onShare) items.push({ label: "Share…", onSelect: handlers.onShare });
  if (handlers.onArchive) items.push({ label: "Archive", disabled: busy, onSelect: handlers.onArchive });
  if (handlers.onDelete) items.push({ label: "Delete", danger: true, disabled: busy, onSelect: handlers.onDelete });
  return items;
}
