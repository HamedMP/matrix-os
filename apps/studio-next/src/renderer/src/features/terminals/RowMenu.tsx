import { AppWindow, Columns2, Copy, Pencil, X } from "lucide-react";
import { useRef } from "react";
import { createPortal } from "react-dom";
import { useClient } from "@/platform/client";
import { shellContext } from "@/platform/shell-context";
import { Menu, MenuItem, MenuSeparator } from "@matrix-os/studio-ui";
import { openTerminal } from "./actions";
import { hintKeys } from "./hints";
import { TERMINAL_KEYS } from "./keymap";
import { factsKey, titleOf } from "./model";
import { copyRowAddress, endRow, renameRow, rowTarget, splitWithRow } from "./row-actions";
import { useTerminals } from "./store";

/** Right-click a terminal in the sidebar (Figma menu 3032:316): open, split right, rename, copy address, close. */
export function TerminalRowMenu({ rowId, at, onClose }: { rowId: string; at: { x: number; y: number }; onClose(): void }) {
  const client = useClient();
  const anchor = useRef<HTMLSpanElement>(null);
  const target = rowTarget(rowId);
  const facts = useTerminals((state) => (target ? state.facts[factsKey(target.computer, target.workspaceId, target.tabId)] : undefined));
  if (!target) return null;
  const run = (action: () => void) => () => { onClose(); action(); };
  const ctx = () => shellContext(client);
  return (
    <>
      {createPortal(<span ref={anchor} aria-hidden className="pointer-events-none fixed size-0" style={{ left: at.x, top: at.y }} />, document.body)}
      <Menu anchor={anchor} open onClose={onClose} label="Terminal" title={facts ? titleOf(facts) : "Terminal"} width={232}>
        <MenuItem icon={AppWindow} shortcut="↵" onSelect={run(() => openTerminal(ctx(), target))}>Open in a tab</MenuItem>
        <MenuItem icon={Columns2} shortcut={hintKeys(TERMINAL_KEYS.splitRight)} onSelect={run(() => splitWithRow(ctx(), target))}>Split right</MenuItem>
        <MenuItem icon={Pencil} onSelect={run(() => renameRow(ctx(), target))}>Rename</MenuItem>
        <MenuItem icon={Copy} onSelect={run(() => void copyRowAddress(ctx(), target))}>Copy address</MenuItem>
        <MenuSeparator />
        <MenuItem icon={X} destructive shortcut={hintKeys(TERMINAL_KEYS.closePane)} onSelect={run(() => void endRow(ctx(), target))}>Close terminal</MenuItem>
      </Menu>
    </>
  );
}
