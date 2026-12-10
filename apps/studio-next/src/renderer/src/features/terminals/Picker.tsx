import { Search, Terminal } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useClient } from "@/platform/client";
import { shellContext } from "@/platform/shell-context";
import { useComputers } from "@/platform/use-computers";
import { useWorkspace } from "@/platform/workspace";
import { Icon, Kbd, Pill, StatusGlyph } from "@matrix-os/studio-ui";
import { isTerminalTab, openTerminal, syncTab } from "./actions";
import { listDirectory, searchScreens, type DirectoryEntry, type SearchHit } from "./api";
import { computerBase } from "./events";
import { localBridge, withThisMac } from "./local";
import { focusedLeaf, sameTarget, split, type PaneTarget } from "./layout";
import { factsKey, statusOf, titleOf } from "./model";
import { computerSlug, highlight, pickerGroups, snippet, type PickerItem } from "./picker-model";
import { useTerminals } from "./store";
import { formatKeys, IS_MAC } from "@/platform/keys";

const SEARCH_DEBOUNCE_MS = 220;

/** ⌘P overlay (Figma 6.7 `3071:23574`). Mounted always; renders while open. */
export function TerminalPicker() {
  const open = useTerminals((state) => state.pickerOpen);
  if (!open) return null;
  return <Picker onClose={() => useTerminals.setState({ pickerOpen: false })} />;
}

function Picker({ onClose }: { onClose(): void }) {
  const client = useClient();
  const { computers } = useComputers();
  const facts = useTerminals((state) => state.facts);
  // This Mac (desktop app) lists its terminals from facts; computers add their directory and screen search.
  const reachable = useMemo(() => withThisMac(computers).filter((computer) => (computer.kind !== "this-mac" || localBridge() !== null) && computer.health !== "offline"), [computers]);
  const remote = useMemo(() => reachable.filter((computer) => computer.kind !== "this-mac"), [reachable]);
  const [directory, setDirectory] = useState<Record<string, DirectoryEntry[]>>({});
  const [hits, setHits] = useState<Record<string, SearchHit[]>>({});
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const previous = useRef<Element | null>(document.activeElement);

  useEffect(() => {
    input.current?.focus();
    const restore = previous.current;
    return () => { if (restore instanceof HTMLElement) restore.focus({ preventScroll: true }); };
  }, []);

  // Addresses: each computer's terminal directory, read once per open.
  useEffect(() => {
    let cancelled = false;
    for (const computer of remote) {
      void computerBase(client, computer.slot).then(listDirectory).then((entries) => {
        if (!cancelled) setDirectory((all) => ({ ...all, [computer.slot]: entries }));
      }).catch((error: unknown) => console.warn("[studio] terminal directory unavailable", error instanceof Error ? error.message : "unknown"));
    }
    return () => { cancelled = true; };
  }, [client, remote]);

  // Screen text: the computer's literal search, debounced, cancelled on the next keystroke.
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) { setHits({}); return; }
    const abort = new AbortController();
    const timer = setTimeout(() => {
      for (const computer of remote) {
        void computerBase(client, computer.slot)
          .then((base) => searchScreens(base, q, computerSlug(computer.label, computer.slot), abort.signal))
          .then((found) => setHits((all) => ({ ...all, [computer.slot]: found })))
          .catch((error: unknown) => { if (!abort.signal.aborted) console.warn("[studio] terminal search unavailable", error instanceof Error ? error.message : "unknown"); });
      }
    }, SEARCH_DEBOUNCE_MS);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [client, remote, query]);

  const items = useMemo<PickerItem[]>(() => {
    const out: PickerItem[] = [];
    for (const computer of reachable) {
      const slug = computerSlug(computer.label, computer.slot);
      const screens = new Map((hits[computer.slot] ?? []).map((hit) => [hit.entry.ref.tabId, hit.line]));
      const entries = directory[computer.slot];
      const rows = entries ?? Object.values(facts).filter((entry) => entry.computer === computer.slot && entry.state === "live")
        .map((entry) => ({ ref: { workspaceId: entry.workspaceId, tabId: entry.tabId }, name: entry.name, space: entry.projectId ?? "main", localAddress: "", cwd: entry.cwd, agent: entry.agent }));
      for (const row of rows) {
        const live = facts[factsKey(computer.slot, row.ref.workspaceId, row.ref.tabId)];
        const screen = screens.get(row.ref.tabId);
        out.push({
          key: `${computer.slot}|${row.ref.tabId}`,
          computer: computer.slot,
          computerLabel: computer.label,
          workspaceId: row.ref.workspaceId,
          tabId: row.ref.tabId,
          title: live ? titleOf(live) : row.name,
          address: row.localAddress ? `${slug}:${row.localAddress}` : "",
          space: row.space,
          status: statusOf(live),
          ...(screen ? { screen } : {}),
        });
      }
    }
    return out;
  }, [reachable, directory, hits, facts]);

  const groups = useMemo(() => pickerGroups(items, query, reachable.map((computer) => computer.slot)), [items, query, reachable]);
  const flat = useMemo(() => groups.flatMap((group) => group.items), [groups]);
  useEffect(() => setIndex(0), [query]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.scrollIntoView({ block: "nearest" });
  }, [index]);

  const choose = (item: PickerItem | undefined, inSplit: boolean) => {
    if (!item) return;
    onClose();
    const target: PaneTarget = { computer: item.computer, workspaceId: item.workspaceId, tabId: item.tabId };
    const ctx = shellContext(client);
    const active = useWorkspace.getState().tabs.find((tab) => tab.id === useWorkspace.getState().activeTabId);
    const layout = active && isTerminalTab(active) ? useTerminals.getState().layouts[active.id] : undefined;
    if (inSplit && active && layout && !sameTarget(focusedLeaf(layout).target, target)) {
      const next = split(layout, layout.focused, "right", target);
      if (next) { useTerminals.getState().setLayout(active.id, next); syncTab(active.id); return; }
    }
    openTerminal(ctx, target);
  };

  let at = -1;
  return (
    <div className="fixed inset-0 z-[65] flex items-start justify-center pt-[343px]" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Find a terminal"
        className="ml-[300px] flex max-h-[calc(100vh-380px)] min-h-0 w-[680px] flex-col overflow-hidden rounded-xl border border-border-default bg-surface-raised shadow-[var(--shadow-dialog)] animate-rise-in"
        onKeyDown={(event) => {
          if (event.key === "Escape") { event.preventDefault(); onClose(); }
          else if (event.key === "ArrowDown") { event.preventDefault(); setIndex((value) => Math.min(value + 1, flat.length - 1)); }
          else if (event.key === "ArrowUp") { event.preventDefault(); setIndex((value) => Math.max(value - 1, 0)); }
          else if (event.key === "Enter") { event.preventDefault(); choose(flat[index], event.metaKey || event.ctrlKey); }
        }}
      >
        <div className="flex h-11 shrink-0 items-center gap-2.5 px-3.5">
          <Icon icon={Search} size={16} className="shrink-0 text-text-muted" />
          <input
            ref={input}
            value={query}
            onChange={(event) => setQuery(event.target.value.slice(0, 128))}
            placeholder="Search terminals"
            aria-label="Search terminals"
            role="combobox"
            aria-expanded="true"
            aria-controls="terminal-picker-results"
            aria-activedescendant={flat[index] ? `terminal-picker-${index}` : undefined}
            className="min-w-0 flex-1 bg-transparent text-[15px] leading-5 text-text-primary caret-text-primary outline-none placeholder:text-text-faint"
          />
          <Pill>{`All machines · ${reachable.length}`}</Pill>
          <Kbd>esc</Kbd>
        </div>
        <div ref={list} id="terminal-picker-results" role="listbox" aria-label="Terminals" className="flex min-h-0 flex-col gap-px overflow-y-auto border-t border-border-default px-1.5 pt-1 pb-2">
          {flat.length === 0 ? (
            <div className="type-small px-2 py-3 text-text-muted">{query ? "No terminal matches." : "No terminals yet."}</div>
          ) : null}
          {groups.map((group) => (
            <div key={group.computer} role="group" aria-label={group.label}>
              <div className="px-2 pt-2 pb-0.5 text-[10px] leading-[13px] font-semibold text-text-faint uppercase">{group.label}</div>
              {group.items.map((item) => {
                at += 1;
                const mine = at;
                const [before, hit, after] = highlight(item.title, query);
                return (
                  <div
                    key={item.key}
                    id={`terminal-picker-${mine}`}
                    data-index={mine}
                    role="option"
                    aria-selected={mine === index}
                    onPointerMove={() => setIndex(mine)}
                    onClick={(event) => choose(item, event.metaKey || event.ctrlKey)}
                    className={`flex cursor-default flex-col gap-[3px] rounded-md px-2 py-1.5 ${mine === index ? "bg-surface-hover" : ""}`}
                  >
                    <div className="flex h-[18px] items-center gap-2">
                      <StatusGlyph status={item.status} />
                      <Icon icon={Terminal} size={16} className="shrink-0 text-text-muted" />
                      <span className="shrink-0 text-[13px] leading-[17px] font-medium whitespace-nowrap text-text-primary">
                        {before}<span className="font-semibold text-tint-text-working">{hit}</span>{after}
                      </span>
                      {item.address ? <span className="shrink-0 rounded-[4px] border border-border-default bg-surface-sunken px-1.5 font-mono text-[11px] leading-[14px] text-text-muted">{item.address}</span> : null}
                      <span className="min-w-0 truncate text-[12px] leading-4 text-text-faint">{item.space}</span>
                      <span className="flex-1" />
                      {mine === index ? <span className="type-caption shrink-0 text-text-faint">↵ attach</span> : null}
                    </div>
                    {item.detail ? <ScreenLine text={item.detail.text} query={query} /> : null}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        <div className="flex h-8 shrink-0 items-center gap-3 bg-surface-sunken px-3.5">
          <span className="text-[11px] leading-[14px] text-text-muted">↵ attach</span>
          <span className="text-[11px] leading-[14px] text-text-muted">{formatKeys("mod+enter", IS_MAC)} open in split</span>
          <span className="flex-1" />
          <span className="truncate text-[11px] leading-[14px] text-text-faint">Searches address, name, space and screen text on every machine</span>
        </div>
      </div>
    </div>
  );
}

function ScreenLine({ text, query }: { text: string; query: string }) {
  const [before, hit, after] = highlight(snippet(text, query), query);
  return (
    <div className="truncate pl-11 font-mono text-[12px] leading-4 whitespace-pre text-text-muted">
      screen: {before}<span className="font-medium text-tint-text-working">{hit}</span>{after}
    </div>
  );
}
