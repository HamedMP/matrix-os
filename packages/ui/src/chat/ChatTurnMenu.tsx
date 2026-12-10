import { ArrowTurnBackwardIcon, Copy01Icon, GitForkIcon, MoreHorizontal } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { useState, type KeyboardEvent, type ReactNode } from "react";
import { formatShortcut, isMacPlatform } from "../studio/primitives/primitive-model.js";

type TurnAction = "revert" | "fork" | "copy";
export type TurnActionSource = "keyboard" | "menu";

export interface ChatTurnMenuProps {
  /**
   * The host's existing rewind to this turn. `keyboard` is the menu-local ⌘⌫ (hosts confirm it with an Undo toast);
   * `menu` is a pick from the open menu, which keeps the inline "Rewound N messages · Undo" marker only.
   */
  onRevert?: (source: TurnActionSource) => void;
  /** The host's existing side chat, reading the chat only up to this turn. */
  onForkSide?: () => void;
  onCopy?: () => Promise<void> | void;
  /** The turn's hover actions; the menu's keys also answer while focus is inside them. */
  children?: ReactNode;
  menuZIndex?: number;
}

const ITEMS: ReadonlyArray<{ action: TurnAction; label: string; shortcut: string; icon: typeof GitForkIcon }> = [
  { action: "revert", label: "Revert to this turn", shortcut: "Mod+Backspace", icon: ArrowTurnBackwardIcon },
  { action: "fork", label: "Fork side chat", shortcut: "Mod+Shift+F", icon: GitForkIcon },
  { action: "copy", label: "Copy", shortcut: "Mod+C", icon: Copy01Icon },
];

/** ⌘⌫ / ⌘⇧F / ⌘C on macOS, the Ctrl forms elsewhere; anything else is not a turn key. */
function turnKey(event: KeyboardEvent, mac: boolean): TurnAction | null {
  const mod = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!mod || event.altKey) return null;
  const key = event.key.toLowerCase();
  if (key === "backspace" && !event.shiftKey) return "revert";
  if (key === "f" && event.shiftKey) return "fork";
  if (key === "c" && !event.shiftKey) return "copy";
  return null;
}

function editableTarget(target: EventTarget): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA");
}

/**
 * Figma 5.12 `3067:21821` turn menu for a user turn: Revert to this turn, Fork side chat, Copy. Shared by Web and
 * Electron Desktop. The keys are menu-local: they act only while focus is inside this turn's actions or its open
 * menu (React carries the menu's key events back here through its portal). There is no window listener and no Studio
 * command, so ⌘⇧F stays Search all output and ⌘C stays system copy everywhere else, and a text selection keeps ⌘C.
 */
export function ChatTurnMenu({ onRevert, onForkSide, onCopy, children, menuZIndex }: ChatTurnMenuProps) {
  const [open, setOpen] = useState(false);
  const mac = isMacPlatform();
  const handlers: Record<TurnAction, ((source: TurnActionSource) => unknown) | undefined> = { revert: onRevert, fork: onForkSide, copy: onCopy };
  const run = (action: TurnAction, source: TurnActionSource) => {
    const handler = handlers[action];
    if (!handler) return;
    setOpen(false);
    const settle = async () => { await handler(source); };
    settle().catch((error: unknown) => {
      console.warn(`[chat] Turn ${action} failed:`, error instanceof Error ? error.name : "UnknownError");
    });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || editableTarget(event.target)) return;
    const action = turnKey(event, mac);
    if (!action || !handlers[action]) return;
    // A text selection keeps ⌘C for the system unless the menu is open.
    const selection = event.currentTarget.ownerDocument.getSelection();
    if (action === "copy" && !open && selection && !selection.isCollapsed) return;
    event.preventDefault();
    event.stopPropagation();
    run(action, "keyboard");
  };
  const items = ITEMS.filter((item) => handlers[item.action]);
  if (!items.length) return <>{children}</>;
  return (
    <div role="group" aria-label="Turn" className="inline-flex items-center gap-0.5" onKeyDown={onKeyDown}>
      {children}
      <DropdownMenu.Root open={open} onOpenChange={setOpen}>
        <DropdownMenu.Trigger asChild>
          <button type="button" aria-label="Turn actions"
            className="message-action-btn inline-flex size-7 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]">
            <HugeiconsIcon icon={MoreHorizontal} size={15} strokeWidth={1.8} aria-hidden="true" />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content aria-label="Turn actions" align="start" sideOffset={6} collisionPadding={12}
            className="matrix-chat-composer-menu fade-in min-w-[220px] rounded-xl border p-1.5"
            style={{ ...(menuZIndex === undefined ? {} : { zIndex: menuZIndex }), background: "var(--bg-overlay)",
              borderColor: "var(--border-default)", boxShadow: "var(--shadow-2)" }}>
            {items.map(({ action, label, shortcut, icon }) => (
              <DropdownMenu.Item key={action} onSelect={() => run(action, "menu")}
                aria-keyshortcuts={shortcut.replace("Mod", mac ? "Meta" : "Control")}
                className="flex cursor-default items-center gap-2 rounded-md px-2.5 py-1.5 text-[13px] outline-none data-[highlighted]:bg-[var(--bg-hover)]"
                style={{ color: "var(--text-primary)" }}>
                <span className="flex size-4 items-center justify-center" style={{ color: "var(--text-secondary)" }}>
                  <HugeiconsIcon icon={icon} size={14} strokeWidth={1.5} aria-hidden />
                </span>
                <span className="flex-1">{label}</span>
                <kbd className="font-sans text-[12px]" aria-hidden="true" style={{ color: "var(--text-tertiary)" }}>{formatShortcut(shortcut, mac)}</kbd>
              </DropdownMenu.Item>
            ))}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  );
}
