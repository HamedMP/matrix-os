import { X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { IS_MAC } from "@/platform/keys";
import { useWorkspace } from "@/platform/workspace";
import { Button, IconButton, Input, Kbd } from "@matrix-os/studio-ui";
import { allCommands, hasCommand, useRunCommand } from "./commands";
import { buildSheet, sheetColumns } from "./shortcut-model";

/** Keyboard shortcuts, Figma 3b.12 `3038:3642`: "?" anywhere (⌘/ too). Lists only keys that are bound. */
export function ShortcutSheet() {
  const open = useWorkspace((state) => state.shortcutsOpen);
  const setOpen = useWorkspace((state) => state.setShortcutsOpen);
  if (!open) return null;
  return <Sheet onClose={() => setOpen(false)} />;
}

function Sheet({ onClose }: { onClose(): void }) {
  const [query, setQuery] = useState("");
  const run = useRunCommand();
  const search = useRef<HTMLInputElement>(null);
  const previous = useRef<Element | null>(document.activeElement);
  useEffect(() => {
    search.current?.focus();
    const restore = previous.current;
    return () => { if (restore instanceof HTMLElement) restore.focus({ preventScroll: true }); };
  }, []);
  const columns = useMemo(() => sheetColumns(buildSheet(allCommands(), IS_MAC, query)), [query]);
  const empty = columns.every((column) => column.length === 0);

  return (
    <div className="fixed inset-0 z-[65] bg-overlay-scrim animate-fade-in" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcut-sheet-title"
        className="absolute top-30 left-1/2 flex max-h-[calc(100vh-160px)] w-[800px] max-w-[calc(100vw-32px)] -translate-x-1/2 flex-col overflow-hidden rounded-xl border border-border-default bg-surface-raised shadow-[var(--shadow-dialog)] animate-rise-in"
        onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); } }}
      >
        <div className="flex h-14 shrink-0 items-center gap-2.5 pr-4 pl-5">
          <h2 id="shortcut-sheet-title" className="type-heading m-0 min-w-0 flex-1 text-text-primary">Keyboard shortcuts</h2>
          <Input ref={search} className="w-60" placeholder="Search shortcuts" aria-label="Search shortcuts" value={query} onChange={(event) => setQuery(event.target.value)} spellCheck={false} />
          <IconButton icon={X} label="Close" onClick={onClose} />
        </div>
        <div className="min-h-0 overflow-y-auto px-5 pt-2 pb-5">
          {empty ? (
            <div className="type-small py-8 text-center text-text-muted">No shortcut matches “{query.trim()}”</div>
          ) : (
            <div className="grid grid-cols-3 gap-6">
              {columns.map((column, index) => (
                <div key={index} className="flex min-w-0 flex-col gap-5">
                  {column.map((group) => (
                    <section key={group.title} aria-label={group.title} className="flex flex-col">
                      <h3 className="type-caption-medium m-0 mb-1.5 text-text-faint">{group.title}</h3>
                      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
                        {group.rows.map((row) => (
                          <li key={row.id} className="flex min-h-7 items-center gap-1.5">
                            <span className="type-body min-w-0 flex-1 text-text-primary">{row.title}</span>
                            {row.keys.map((key, at) => <Kbd key={at} className="min-w-[18px] justify-center">{key}</Kbd>)}
                          </li>
                        ))}
                      </ul>
                    </section>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="type-caption flex h-9 shrink-0 items-center gap-3 border-t border-border-default bg-surface-sunken pr-3 pl-5 text-text-faint">
          <span className="min-w-0 flex-1 truncate">Change any shortcut in Settings › Shortcuts</span>
          {hasCommand("settings.shortcuts") ? (
            <Button size="sm" variant="ghost" onClick={() => { onClose(); run("settings.shortcuts"); }}>Customize</Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
