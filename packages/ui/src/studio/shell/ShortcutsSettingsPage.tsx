import { libraryEntries } from "./LibrarySettings.js";
import { useLibraryBindings } from "./library-bindings.js";
import { useState } from "react";
import { useRegistry } from "../registry/create-registry.js";
import { studioCommands, visibleEntries } from "../registry/registries.js";
import { groupShortcuts, shortcutEntries } from "../model/shortcuts.js";
import { Kbd } from "../primitives/Kbd.js";
import { SidebarSearch } from "../primitives/SidebarSearch.js";

/**
 * Settings · Shortcuts (Figma 3g.11 `3049:14827`): generated from the same command registry as the
 * palette and the `?` sheet (R29), so a command can never appear in only one of them.
 * Registered with WS-15 `registerSettingsPage({ id: "shortcuts" })` when that host exists.
 */
export function ShortcutsSettingsPage({ isFlagOn }: { isFlagOn: (flag: string) => boolean }) {
  const [query, setQuery] = useState("");
  const commands = visibleEntries(useRegistry(studioCommands), isFlagOn);
  const keys = useLibraryBindings();
  const groups = groupShortcuts(libraryEntries(keys, query, false, shortcutEntries(commands, query)));
  return (
    <div className="st-root st-settings-page">
      <h2 className="st-dialog-title">Shortcuts</h2>
      <p className="st-dialog-desc">Every action in Studio, with its key. The same list powers ⌘K and the ? sheet.</p>
      <div style={{ margin: "12px 0", maxWidth: 320 }}><SidebarSearch value={query} onChange={setQuery} placeholder="Search shortcuts" shortcut="" /></div>
      {groups.map(({ group, entries }) => (
        <section key={group} aria-label={group} className="st-settings-group">
          <h3 className="st-menu-label">{group}</h3>
          {entries.map((entry) => (
            <div key={entry.id} className="st-settings-row">
              <span>{entry.title}</span>
              <Kbd shortcut={entry.shortcut} raw={entry.shortcut === "?"} />
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}
