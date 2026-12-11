import type { EffectiveShortcuts } from "@matrix-os/contracts/keyboard-shortcuts";
import type { StudioKeyboardHost } from "../model/keyboard-commands.js";
import { useState } from "react";
import { X } from "lucide-react";
import { Dialog } from "../../Dialog.js";
import { Button } from "../../Button.js";
import { useRegistry } from "../registry/create-registry.js";
import { studioCommands, visibleEntries } from "../registry/registries.js";
import { groupShortcuts, shortcutEntries, withHostShortcuts, type HostShortcut } from "../model/shortcuts.js";
import { Kbd } from "../primitives/Kbd.js";
import { IconButton } from "../primitives/IconButton.js";
import { isMacPlatform } from "../primitives/primitive-model.js";

export interface ShortcutSheetProps {
  host?: StudioKeyboardHost;
  nativeBindings?: EffectiveShortcuts;
  open: boolean;
  onClose: () => void;
  isFlagOn: (flag: string) => boolean;
  onOpenSettings?: () => void;
  /** Shortcuts this host cannot receive (Web: `BROWSER_RESERVED_SHORTCUTS`); they are not listed. */
  omitShortcuts?: readonly string[];
  /** Keys this host binds outside the registry (Electron: Settings ⌘,), placed where Figma 3b.12 puts them. */
  hostShortcuts?: readonly HostShortcut[];
}

/** One Kbd per key, as Figma draws them ("⌘" "K"); "?" and "F2" stay whole. */
function Keys({ shortcut }: { shortcut: string }) {
  const mac = isMacPlatform();
  const parts = shortcut === "?" ? ["?"] : shortcut.split("+").filter(Boolean);
  // Off macOS, Meta beside Ctrl is the Super key (Ctrl+Meta+1 is not "Ctrl Ctrl 1").
  const superKey = !mac && parts.includes("Ctrl") && parts.includes("Meta");
  return (
    <span className="st-shortcut-keys">
      {parts.map((part, index) => (superKey && part === "Meta"
        ? <Kbd key={`${part}-${index}`} shortcut="Super" raw />
        : <Kbd key={`${part}-${index}`} shortcut={part} raw={part === "?"} />))}
    </span>
  );
}

/**
 * Figma 3b.12 Shortcuts `3038:3642`: an 800 px sheet with a search in the header, groups in three columns, and
 * "Customize" in a sunken footer. The same registry feeds the palette and Settings → Shortcuts.
 */
export function ShortcutSheet({ host: keyboardHost, open, onClose, isFlagOn, onOpenSettings, omitShortcuts, nativeBindings, hostShortcuts = [] }: ShortcutSheetProps) {
  const [query, setQuery] = useState("");
  const commands = visibleEntries(useRegistry(studioCommands), isFlagOn);
  const q = query.trim().toLowerCase();
  const host = hostShortcuts.filter((entry) => !q || entry.title.toLowerCase().includes(q) || entry.group.toLowerCase().includes(q));
  const groups = groupShortcuts(withHostShortcuts(shortcutEntries(commands, query, omitShortcuts, undefined, undefined, keyboardHost, nativeBindings), host));
  return (
    <Dialog open={open} onClose={onClose} tone="studio" className="st-shortcut-sheet" aria-label="Keyboard shortcuts">
      <div className="st-shortcut-sheet-header">
        <h2 className="st-shortcut-sheet-title">Keyboard shortcuts</h2>
        <span className="st-shortcut-sheet-spacer" />
        <input className="st-input st-shortcut-sheet-search" type="search" aria-label="Search shortcuts" placeholder="Search shortcuts" value={query} onChange={(event) => setQuery(event.target.value)} />
        <IconButton icon={X} label="Close" onClick={onClose} />
      </div>
      <div className="st-shortcut-sheet-columns">
        {groups.length === 0 ? <p className="st-dialog-desc">No shortcut matches “{query}”.</p> : null}
        {groups.map(({ group, entries }) => (
          <section key={group} aria-label={group} className="st-shortcut-group">
            <div className="st-shortcut-group-label">{group}</div>
            {entries.map((entry) => (
              <div key={entry.id} className="st-shortcut-row">
                <span className="st-menu-item-label">{entry.title}</span>
                <span className="st-shortcut-alternatives">
                  {[entry.shortcut, ...(entry.alternatives ?? [])].map((shortcut) => <Keys key={shortcut} shortcut={shortcut} />)}
                </span>
              </div>
            ))}
          </section>
        ))}
      </div>
      <div className="st-shortcut-sheet-footer">
        <span>Change any shortcut in Settings → Shortcuts</span>
        {onOpenSettings ? <Button tone="studio" variant="ghost" size="sm" onClick={onOpenSettings}>Customize</Button> : null}
      </div>
    </Dialog>
  );
}
