import { Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useClient } from "@/platform/client";
import { IS_MAC, formatKeys } from "@/platform/keys";
import { registry } from "@/platform/registry";
import { shellContext } from "@/platform/shell-context";
import { useWorkspace } from "@/platform/workspace";
import { Icon } from "@matrix-os/studio-ui";
import { allCommands, runCommand } from "./commands";

interface Entry { id: string; title: string; group: string; keys?: string | undefined; run(): void }

/** ⌘K: every registered command plus "Go to" each rail destination. Type to filter, ↑↓ Enter, Esc. */
export function CommandPalette() {
  const open = useWorkspace((state) => state.paletteOpen);
  const setOpen = useWorkspace((state) => state.setPaletteOpen);
  if (!open) return null;
  return <Palette onClose={() => setOpen(false)} />;
}

function Palette({ onClose }: { onClose(): void }) {
  const client = useClient();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const previous = useRef<Element | null>(document.activeElement);
  useEffect(() => {
    input.current?.focus();
    const restore = previous.current;
    return () => { if (restore instanceof HTMLElement) restore.focus({ preventScroll: true }); };
  }, []);

  const entries = useMemo<Entry[]>(() => {
    const ctx = shellContext(client);
    const commands = allCommands()
      .filter((command) => !command.hidden && (!command.enabled || command.enabled(ctx)))
      .map((command) => ({ id: command.id, title: command.title, group: command.group ?? "Commands", keys: command.keys, run: () => runCommand(command, shellContext(client)) }));
    const goTo = registry.rail.map((item) => ({ id: `go.${item.featureId}`, title: `Go to ${item.label}`, group: "Go to", run: () => useWorkspace.getState().setRail(item.featureId) }));
    return [...commands, ...goTo];
  }, [client]);

  const filtered = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return entries.filter((entry) => words.every((word) => entry.title.toLowerCase().includes(word) || entry.group.toLowerCase().includes(word)));
  }, [entries, query]);
  useEffect(() => setIndex(0), [query]);

  const choose = (entry: Entry | undefined) => {
    if (!entry) return;
    onClose();
    entry.run();
  };

  return (
    <div className="fixed inset-0 z-[65] flex items-start justify-center pt-[12vh]" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Commands"
        className="w-[560px] overflow-hidden rounded-lg border border-border-default bg-surface-raised shadow-[0_1px_1.5px_rgba(0,0,0,0.06),0_8px_24px_rgba(0,0,0,0.16)]"
        onKeyDown={(event) => {
          if (event.key === "Escape") { event.preventDefault(); onClose(); }
          else if (event.key === "ArrowDown") { event.preventDefault(); setIndex((value) => Math.min(value + 1, filtered.length - 1)); }
          else if (event.key === "ArrowUp") { event.preventDefault(); setIndex((value) => Math.max(value - 1, 0)); }
          else if (event.key === "Enter") { event.preventDefault(); choose(filtered[index]); }
        }}
      >
        <div className="flex h-11 items-center gap-2 border-b border-border-default px-3">
          <Icon icon={Search} size={14} className="text-text-muted" />
          <input
            ref={input}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Type a command"
            aria-label="Command"
            className="type-body min-w-0 flex-1 bg-transparent text-text-primary outline-none placeholder:text-text-faint"
          />
        </div>
        <div role="listbox" aria-label="Results" className="max-h-[360px] overflow-y-auto p-1">
          {filtered.length === 0 ? <div className="type-small px-2 py-3 text-text-muted">No matching commands</div> : null}
          {filtered.map((entry, at) => (
            <div
              key={entry.id}
              role="option"
              aria-selected={at === index}
              onPointerMove={() => setIndex(at)}
              onClick={() => choose(entry)}
              className={`type-body flex h-8 items-center gap-2 rounded-md px-2 text-text-primary ${at === index ? "bg-sidebar-hover" : ""}`}
            >
              <span className="min-w-0 flex-1 truncate">{entry.title}</span>
              <span className="type-caption text-text-faint">{entry.keys ? formatKeys(entry.keys, IS_MAC) : entry.group}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
