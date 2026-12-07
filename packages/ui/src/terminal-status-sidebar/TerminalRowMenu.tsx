"use client";

import * as ContextMenu from "@radix-ui/react-context-menu";
import { useRef, type ReactElement } from "react";

interface TerminalRowMenuProps {
  name: string;
  children: ReactElement;
  disabled: boolean;
  pinned: boolean;
  onRename(): void;
  onTogglePin?(): void;
  onOpenInTab?(): void;
  onClose?(): void;
}

const itemClass = "flex cursor-default items-center rounded px-2.5 py-1.5 text-[13px] outline-none data-[highlighted]:bg-[var(--bg-hover,var(--muted))]";

export function TerminalRowMenu({ name, children, disabled, pinned, onRename, onTogglePin, onOpenInTab, onClose }: TerminalRowMenuProps) {
  const handOffFocus = useRef(false);
  return (
    <ContextMenu.Root modal={false} onOpenChange={(open) => { if (open) handOffFocus.current = false; }}>
      <ContextMenu.Trigger asChild disabled={disabled}>{children}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content aria-label={`Terminal actions for ${name}`}
          className="z-[100] min-w-[164px] rounded-lg border p-1 shadow-lg"
          style={{ background: "var(--bg-overlay, var(--popover))", color: "var(--text-primary, var(--popover-foreground))", borderColor: "var(--border-default, var(--border))" }}
          onCloseAutoFocus={(event) => { if (handOffFocus.current) event.preventDefault(); }}>
          <ContextMenu.Item className={itemClass} onSelect={() => { handOffFocus.current = true; onRename(); }}>Rename…</ContextMenu.Item>
          {onTogglePin ? <ContextMenu.Item className={itemClass} onSelect={onTogglePin}>{pinned ? "Unpin Terminal" : "Pin Terminal"}</ContextMenu.Item> : null}
          {onOpenInTab ? <ContextMenu.Item className={itemClass} onSelect={onOpenInTab}>Open in Tab</ContextMenu.Item> : null}
          {onClose ? <>
            <ContextMenu.Separator className="my-1 border-t border-[var(--border-default,var(--border))]" />
            <ContextMenu.Item className={itemClass} style={{ color: "var(--danger-text, var(--destructive))" }}
              onSelect={() => { handOffFocus.current = true; onClose(); }}>Close Terminal</ContextMenu.Item>
          </> : null}
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
