import { useState } from "react";
import { useRegistry } from "../registry/create-registry.js";
import { studioCommands, visibleEntries } from "../registry/registries.js";
import { groupShortcuts, shortcutEntries } from "../model/shortcuts.js";
import { Kbd } from "../primitives/Kbd.js";
import { SidebarSearch } from "../primitives/SidebarSearch.js";
import { StudioDialog } from "./StudioDialog.js";

export interface ShortcutSheetProps {
  open: boolean;
  onClose: () => void;
  isFlagOn: (flag: string) => boolean;
  onOpenSettings?: () => void;
  /** Shortcuts this host cannot receive (Web: `BROWSER_RESERVED_SHORTCUTS`); they are not listed. */
  omitShortcuts?: readonly string[];
}

/** Figma 3b.12 Shortcuts `3038:3642`: grouped, searchable; the same registry feeds the palette and Settings. */
export function ShortcutSheet({ open, onClose, isFlagOn, onOpenSettings, omitShortcuts }: ShortcutSheetProps) {
  const [query, setQuery] = useState("");
  const commands = visibleEntries(useRegistry(studioCommands), isFlagOn);
  const groups = groupShortcuts(shortcutEntries(commands, query, omitShortcuts));
  return (
    <StudioDialog
      open={open}
      onClose={onClose}
      title="Keyboard shortcuts"
      footer={onOpenSettings ? <button type="button" className="st-btn" data-variant="ghost" data-size="sm" onClick={onOpenSettings}>Customize in Settings</button> : undefined}
    >
      <div style={{ marginTop: 12 }}><SidebarSearch value={query} onChange={setQuery} placeholder="Search shortcuts" shortcut="" /></div>
      <div style={{ maxHeight: 420, overflowY: "auto", marginTop: 8 }}>
        {groups.length === 0 ? <p className="st-dialog-desc">No shortcut matches “{query}”.</p> : null}
        {groups.map(({ group, entries }) => (
          <section key={group} aria-label={group}>
            <div className="st-menu-label">{group}</div>
            {entries.map((entry) => (
              <div key={entry.id} className="st-menu-item" style={{ cursor: "default" }}>
                <span className="st-menu-item-label">{entry.title}</span>
                <Kbd shortcut={entry.shortcut} raw={entry.shortcut === "?"} />
              </div>
            ))}
          </section>
        ))}
      </div>
    </StudioDialog>
  );
}
