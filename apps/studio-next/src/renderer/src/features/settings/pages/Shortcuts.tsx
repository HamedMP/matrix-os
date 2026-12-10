import { Pencil } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Button, cx, IconButton, Input, Kbd } from "@matrix-os/studio-ui";
import { IS_MAC } from "@/platform/keys";
import { allCommands } from "@/shell/commands";
import { useLocalPrefs } from "../data/local-prefs";
import { saveOwnerPref, useOwnerPrefs } from "../data/owner-prefs";
import { OwnerPrefTip } from "../OwnerPrefTip";
import { conflictFor, keysFromEvent, keyTokensFor, shortcutGroups, type ShortcutRow } from "../data/shortcuts";
import { Card } from "../parts";
import { recording } from "../ShortcutOverrides";

/**
 * 3g.11 Settings · Shortcuts (`3049:14827`): search, then each group of real bindings with keycaps
 * and a pencil. The pencil records new keys (Esc cancels, Backspace clears); a key another command
 * uses is refused with its name. "Reset to defaults" per group. Saved to the owner's keybindings on
 * Main (`/api/studio/keybindings`), so they follow you; on this device only when Main can't keep them.
 */
export function ShortcutsPage() {
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const overrides = useLocalPrefs((state) => state.shortcuts);
  const mode = useOwnerPrefs("keybindings");
  const saveKeys = (next: Record<string, string>) => void saveOwnerPref("keybindings", { shortcuts: next });
  const commands = useMemo(() => allCommands(), []);
  const groups = shortcutGroups(commands, overrides, query);

  const save = (id: string, keys: string | null) => {
    const next = { ...overrides };
    const command = commands.find((candidate) => candidate.id === id);
    if (keys === null) delete next[id];
    else if (keys === (command?.keys ?? "")) delete next[id];
    else next[id] = keys;
    saveKeys(next);
    setEditing(null);
  };
  const resetGroup = (rows: readonly ShortcutRow[]) => {
    const next = { ...overrides };
    for (const row of rows) delete next[row.id];
    saveKeys(next);
  };

  return (
    <div className="flex flex-col">
      <div className="flex items-center gap-2">
        <Input type="search" aria-label="Search shortcuts" placeholder="Search shortcuts" value={query} onChange={(event) => setQuery(event.target.value.slice(0, 60))} onKeyDown={(event) => { if (event.key === "Escape" && query) { event.stopPropagation(); setQuery(""); } }} className="w-full" />
        <OwnerPrefTip mode={mode.keybindings} label="Shortcuts saved on this device" />
      </div>
      {groups.length === 0 ? <p className="type-small m-0 mt-6 text-text-muted">No shortcut matches “{query.trim()}”.</p> : null}
      {groups.map((group) => (
        <section key={group.title} aria-label={group.title} className="mt-[30px] flex flex-col gap-2">
          <div className="flex h-6 items-center">
            <h2 className="type-heading m-0 flex-1 text-text-primary">{group.title}</h2>
            {group.rows.some((row) => row.changed) ? <Button size="sm" variant="ghost" onClick={() => resetGroup(group.rows)}>Reset to defaults</Button> : null}
          </div>
          <Card label={group.title}>
            {group.rows.map((row) => (
              <ShortcutLine
                key={row.id}
                row={row}
                editing={editing === row.id}
                onEdit={() => setEditing(row.id)}
                onCancel={() => setEditing(null)}
                onSave={(keys) => save(row.id, keys)}
                conflict={(keys) => conflictFor(keys, row.id, commands, overrides)?.title ?? null}
              />
            ))}
          </Card>
        </section>
      ))}
    </div>
  );
}

function ShortcutLine({ row, editing, onEdit, onCancel, onSave, conflict }: {
  row: ShortcutRow;
  editing: boolean;
  onEdit(): void;
  onCancel(): void;
  onSave(keys: string): void;
  conflict(keys: string): string | null;
}) {
  const recorder = useRef<HTMLButtonElement>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!editing) return;
    recording.active = true;
    setMessage(null);
    recorder.current?.focus();
    return () => { recording.active = false; };
  }, [editing]);

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") return onCancel();
    if (event.key === "Backspace" && !event.metaKey && !event.ctrlKey) return onSave("");
    const keys = keysFromEvent(event.nativeEvent, IS_MAC);
    if (!keys) {
      if (!["Meta", "Control", "Alt", "Shift"].includes(event.key)) setMessage(IS_MAC ? "Use ⌘, ⌃ or ⌥ with a key." : "Use Ctrl or Alt with a key.");
      return;
    }
    const taken = conflict(keys);
    if (taken) return setMessage(`Used by “${taken}”.`);
    onSave(keys);
  };

  return (
    <div className={cx("flex h-10 items-center gap-3 border-b border-border-default px-4", editing && "bg-surface-hover")}>
      <span className="type-body min-w-0 flex-1 truncate text-text-primary">{row.title}</span>
      {editing ? (
        <button
          ref={recorder}
          type="button"
          onKeyDown={onKeyDown}
          onBlur={onCancel}
          aria-label={`New keys for ${row.title}. Esc cancels, Backspace clears.`}
          className="type-small rounded-sm px-1.5 py-0.5 text-text-muted outline-none"
        >
          {message ?? "Press keys… Esc cancels"}
        </button>
      ) : row.keys ? (
        <span className="flex items-center gap-1" aria-label={keyTokensFor(row.keys, IS_MAC).join(" ")}>
          {keyTokensFor(row.keys, IS_MAC).map((token, index) => <Kbd key={`${token}-${index}`}>{token}</Kbd>)}
        </span>
      ) : (
        <span className="type-small text-text-faint">Not set</span>
      )}
      <IconButton icon={Pencil} label={`Change keys for ${row.title}`} onClick={editing ? onCancel : onEdit} />
    </div>
  );
}
