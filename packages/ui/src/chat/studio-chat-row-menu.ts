import { Archive, FolderInput, GitFork, Mail, MailOpen, Pencil, Pin, PinOff, Share, Trash2, type LucideIcon } from "lucide-react";
import { studioRefComputerId } from "@matrix-os/contracts/studio";
import { registerSidebarRowMenu, sidebarRowMenus, type RowMenuContext, type RowMenuGroup } from "../studio/registry/registries.js";
import { chatMenuItems, type ChatMenuHandlers } from "./chat-menu-items.js";
import type { ChatContextMenuAction } from "./ChatContextMenu.js";

/**
 * The host that owns the Studio sidebar's chat rows: its computer, and for one chat the same handlers its own chat
 * row menu passes to `chatMenuItems("row", …)` (null when it does not list that chat).
 */
export interface StudioChatRowHost {
  computerId: string;
  handlers(chatId: string): ChatMenuHandlers | null;
}

let host: StudioChatRowHost | null = null;

/** Set before the sidebar renders: row menus are built while it renders. Returns a reset for this host only. */
export function setStudioChatRowHost(next: StudioChatRowHost | null): () => void {
  host = next;
  return () => { if (host === next) host = null; };
}

const rowComputerId = (ctx: RowMenuContext) => (ctx.ref ? studioRefComputerId(ctx.ref) : null) ?? ctx.computerId;

/** This chat's entry, exactly as the host's own row menu builds it (capabilities, busy rules, labels). */
function chatAction(ctx: RowMenuContext, label: string): ChatContextMenuAction | undefined {
  if (!host || ctx.rowKind !== "chat" || rowComputerId(ctx) !== host.computerId) return undefined;
  const handlers = host.handlers(ctx.id);
  return handlers ? chatMenuItems("row", handlers).find((item) => item.label === label) : undefined;
}

interface Entry { id: string; label: string; icon: LucideIcon; group: RowMenuGroup; order: number; destructive?: boolean }

/** Figma L10.1 (`3186:141825`): Rename · Pin · Move to project › · Fork · Share… | Archive · Delete. */
const ENTRIES: readonly Entry[] = [
  { id: "chat.rename", label: "Rename", icon: Pencil, group: "edit", order: 10 },
  { id: "chat.pin", label: "Pin", icon: Pin, group: "edit", order: 20 },
  { id: "chat.unpin", label: "Unpin", icon: PinOff, group: "edit", order: 20 },
  // Kept from the shipped chat menus, right after the place group (chatMenuItems).
  { id: "chat.mark-read", label: "Mark as read", icon: MailOpen, group: "edit", order: 35 },
  { id: "chat.mark-unread", label: "Mark as unread", icon: Mail, group: "edit", order: 35 },
  { id: "chat.fork", label: "Fork", icon: GitFork, group: "edit", order: 40 },
  { id: "chat.share", label: "Share…", icon: Share, group: "edit", order: 50 },
  { id: "chat.archive", label: "Archive", icon: Archive, group: "destructive", order: 10, destructive: false },
  { id: "chat.delete", label: "Delete", icon: Trash2, group: "destructive", order: 20, destructive: true },
];

const MOVE_LABEL = "Move to project";

/** Registers the chat row entries once; each host then supplies its handlers with `setStudioChatRowHost`. */
export function registerStudioChatRowMenu(): void {
  if (sidebarRowMenus.get("chat.rename")) return;
  for (const entry of ENTRIES) {
    registerSidebarRowMenu({
      ...entry, rowKinds: ["chat"],
      when: (ctx) => Boolean(chatAction(ctx, entry.label)),
      disabled: (ctx) => chatAction(ctx, entry.label)?.disabled === true,
      run: (ctx) => { const item = chatAction(ctx, entry.label); if (item && !item.disabled) item.onSelect?.(); },
    });
  }
  registerSidebarRowMenu({
    id: "chat.move", rowKinds: ["chat"], group: "edit", order: 30, label: MOVE_LABEL, icon: FolderInput,
    when: (ctx) => Boolean(chatAction(ctx, MOVE_LABEL)),
    disabled: (ctx) => chatAction(ctx, MOVE_LABEL)?.disabled === true,
    children: (ctx) => (chatAction(ctx, MOVE_LABEL)?.children ?? []).map((child, index) => ({
      id: `move:${index}`, label: child.label, disabled: child.disabled,
      run: () => { if (!child.disabled) child.onSelect?.(); },
    })),
  });
}
