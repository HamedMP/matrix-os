import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { Menu } from "./Menu.js";
import { modifiers, type Bindings } from "./library-navigation.js";
import { modifierLabel, saveBinding, useLibraryBindings } from "./library-bindings.js";
import type { ShortcutEntry } from "../model/shortcuts.js";

const labels: Record<keyof Bindings, string> = {
  top: "Place tabs",
  left: "Session tabs",
  computer: "Computers",
  space: "Spaces",
  directory: "Browse computers, projects or Spaces",
};
export function LibrarySettings() {
  const keys = useLibraryBindings();
  const [failed, setFailed] = useState(false);
  return (
    <section className="st-root st-library-settings" aria-label="Studio navigation">
      <div>
        <h3>Studio navigation</h3>
        <button type="button" onClick={() => setFailed(!saveBinding())}>
          Reset defaults
        </button>
      </div>
      <p>Hold a modifier to see tab numbers. Choosing an assigned modifier swaps the two groups.</p>
      {(Object.keys(labels) as (keyof Bindings)[]).map((row) => {
        const options = modifiers.filter((mod) => row !== "directory" || mod !== "Meta");
        const suffix = row === "directory" ? "C / P / S" : row === "top" || row === "left" ? "1–9, W" : "1–9";
        return (
          <div key={row}>
            <span>{labels[row]}</span>
            <Menu
              label={labels[row]}
              align="end"
              sections={[
                {
                  id: row,
                  items: options.map((value) => ({
                    id: value,
                    label: modifierLabel(value) + suffix,
                    checked: keys[row] === value,
                    onSelect: () => setFailed(!saveBinding(row, value)),
                  })),
                },
              ]}
              trigger={
                <button type="button" aria-label={labels[row] + " shortcut"}>
                  {modifierLabel(keys[row])}
                  {suffix}
                  <ChevronDown />
                </button>
              }
            />
          </div>
        );
      })}
      <p>Choose a directory, then press 1–9 to open an item. ⌘⌥1–4 opens All sessions, Agents, Terminals or Chats.</p>
      {failed && <p role="alert">Couldn’t save shortcuts on this device.</p>}
    </section>
  );
}

export function libraryEntries(keys: Bindings, query: string, browser: boolean, entries: ShortcutEntry[]): ShortcutEntry[] {
  const replaced = [
    "studio.tab-n",
    "studio.tab-close",
    "studio.computer-n",
    "studio.view-desktop",
    "studio.view-canvas",
    "studio.view-studio",
    "terminal.next",
    "terminal.previous",
  ];
  const rows = [
    ["top", "Switch place tab", keys.top + "+1–9"],
    ["left", "Switch session tab", keys.left + "+1–9"],
    ["computer", "Go to computer", keys.computer + "+1–9"],
    ["space", "Go to Space", keys.space + "+1–9"],
    ["directory", "Computers, projects, Spaces", keys.directory + "+C/P/S"],
    ["sessions", "Session views", "Meta+Alt+1–4"],
    ["overview", "Place overview", "Meta+0"],
    ["all", "All computers", "Alt+0"],
    ["history", "Back / forward", "Meta+[/]"],
    ["desktop", "Switch to Desktop", "Ctrl+Meta+Shift+1"],
    ["canvas", "Switch to Canvas", "Ctrl+Meta+Shift+2"],
    ["studio", "Switch to Studio", "Ctrl+Meta+Shift+3"],
    ["terminals", "Previous / next terminal", "Ctrl+Shift+[/]"],
    ["close-left", "Close session tab", keys.left + "+W"],
    ["close-top", "Close place tab", keys.top + "+W"],
  ] as const;
  const navigation = rows
    .filter(
      ([, title, shortcut]) =>
        !(browser && shortcut === "Meta+W") &&
        (title + " " + shortcut + " tabs").toLowerCase().includes(query.trim().toLowerCase()),
    )
    .map(([id, title, shortcut]) => ({
      id: "library." + id,
      title,
      shortcut,
      group: ["studio", "canvas", "desktop"].includes(id) ? "Views" : "Tabs",
    }));
  return [...entries.filter((entry) => !replaced.includes(entry.id)), ...navigation];
}
