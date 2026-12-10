import { Bot, ClipboardPaste, Columns2, Copy, EyeOff, Maximize2, Pencil, Rows2, Search, X } from "lucide-react";
import { findLeaf } from "./layout";
import { useSpawnDialog } from "./SpawnDialog";
import { useRef } from "react";
import { createPortal } from "react-dom";
import { useClient } from "@/platform/client";
import { shellContext } from "@/platform/shell-context";
import { Menu, MenuItem, MenuSeparator } from "@matrix-os/studio-ui";
import { closePane, hidePane, paneActions, splitPane } from "./actions";
import { hintKeys } from "./hints";
import { TERMINAL_KEYS } from "./keymap";
import { useTerminals } from "./store";
import { paneTerminal } from "./XtermView";
import { formatKeys, IS_MAC } from "@/platform/keys";

/** Right-click on a pane: copy, paste, split, zoom, rename, find, hide, end. */
export function PaneMenu({ tabId, leafId, at, onClose }: { tabId: string; leafId: string; at: { x: number; y: number }; onClose(): void }) {
  const client = useClient();
  const anchor = useRef<HTMLSpanElement>(null);
  const terminal = paneTerminal(leafId);
  const selection = terminal?.term.getSelection() ?? "";
  const run = (action: () => void) => () => { onClose(); action(); };
  const ctx = () => shellContext(client);
  return (
    <>
      {createPortal(<span ref={anchor} aria-hidden className="pointer-events-none fixed size-0" style={{ left: at.x, top: at.y }} />, document.body)}
      <Menu anchor={anchor} open onClose={onClose} label="Terminal" width={232}>
        <MenuItem icon={Copy} disabled={!selection} shortcut={formatKeys("mod+c", IS_MAC)} onSelect={run(() => {
          void navigator.clipboard.writeText(selection).catch((error: unknown) => console.warn("[studio] copy failed", error instanceof Error ? error.name : "unknown"));
        })}>Copy</MenuItem>
        <MenuItem icon={ClipboardPaste} shortcut={formatKeys("mod+v", IS_MAC)} onSelect={run(() => {
          void navigator.clipboard.readText().then((text) => { if (text) terminal?.term.paste(text); terminal?.focus(); })
            .catch((error: unknown) => console.warn("[studio] paste failed", error instanceof Error ? error.name : "unknown"));
        })}>Paste</MenuItem>
        <MenuSeparator />
        <MenuItem icon={Columns2} shortcut={hintKeys(TERMINAL_KEYS.splitRight)} onSelect={run(() => void splitPane(ctx(), tabId, "right", leafId))}>Split right</MenuItem>
        <MenuItem icon={Rows2} shortcut={hintKeys(TERMINAL_KEYS.splitDown)} onSelect={run(() => void splitPane(ctx(), tabId, "down", leafId))}>Split down</MenuItem>
        <MenuItem icon={Maximize2} shortcut={hintKeys(TERMINAL_KEYS.zoom)} onSelect={run(() => paneActions.zoom(tabId))}>Zoom pane</MenuItem>
        <MenuItem icon={Bot} onSelect={run(() => {
          const leaf = useTerminals.getState().layouts[tabId] ? findLeaf(useTerminals.getState().layouts[tabId]!, leafId) : undefined;
          if (leaf) useSpawnDialog.getState().show({ tabId, leafId, target: leaf.target });
        })}>Open new agent…</MenuItem>
        <MenuSeparator />
        <MenuItem icon={Pencil} shortcut="F2" onSelect={run(() => useTerminals.setState({ renaming: leafId }))}>Rename</MenuItem>
        <MenuItem icon={Search} shortcut={hintKeys(TERMINAL_KEYS.find)} onSelect={run(() => useTerminals.setState({ findTab: tabId }))}>Find</MenuItem>
        <MenuItem icon={EyeOff} shortcut={hintKeys(TERMINAL_KEYS.hidePane)} onSelect={run(() => hidePane(ctx(), tabId, leafId))}>Hide pane</MenuItem>
        <MenuItem icon={X} destructive shortcut={hintKeys(TERMINAL_KEYS.closePane)} onSelect={run(() => void closePane(ctx(), tabId, leafId))}>End terminal</MenuItem>
      </Menu>
    </>
  );
}
