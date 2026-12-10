// ⌘P "Find terminal" (spec 2772 S2, S4; Figma 6.7 3071:23574). Results are
// grouped by computer; Enter attaches, ⌘Enter opens in a split.
import { useId, useMemo, useState, type KeyboardEvent, type ReactElement } from "react";
import { Search, Terminal } from "lucide-react";
import { terminalSearchHeader, type TerminalSearchHit } from "@matrix-os/contracts/terminal-search";
import type { TerminalAgentStatus } from "@matrix-os/contracts/terminal-agent-status";
import { Button } from "../Button.js";
import { formatShortcut, statusLabel } from "../studio/primitives/primitive-model.js";
import { compactAge, isStatusStale, terminalStatusLabel } from "./address-status";
import { matchesTerminalGotoFilter, TERMINAL_GOTO_FILTERS, terminalGotoStatus, type TerminalGotoFilter } from "./status-filter";
import { useFanoutSearch, type FanoutResult, type SearchComputer } from "./use-fanout-search";

export interface QuickTerminalSearchOpen {
  computer: string;
  address: string;
  hit: TerminalSearchHit;
  split: boolean;
}

function highlightMatch(text: string, query: string) {
  const match = query.trim();
  const start = match ? text.toLowerCase().indexOf(match.toLowerCase()) : -1;
  if (start < 0) return text;
  const end = start + match.length;
  return <>{text.slice(0, start)}<mark>{text.slice(start, end)}</mark>{text.slice(end)}</>;
}

export function QuickTerminalSearch(props: {
  computers: readonly SearchComputer[];
  liveStatusOf?(computer: string, ref: TerminalSearchHit["entry"]["ref"]): Pick<TerminalAgentStatus, "status" | "stale"> | null;
  onOpen(target: QuickTerminalSearchOpen): void;
  onClose(): void;
  onRetry?(): void;
  now?: number;
  initialQuery?: string;
}): ReactElement {
  const [query, setQuery] = useState(props.initialQuery ?? "");
  const listId = useId();
  const [selection, setSelection] = useState<{ result: FanoutResult; key: string } | null>(null);
  const [filter, setFilter] = useState<TerminalGotoFilter>("all");
  const state = useFanoutSearch(props.computers, query);
  const now = props.now ?? Date.now();
  const result = state.phase === "done" ? state.result : state.phase === "loading" ? state.previous : null;
  const { liveStatusOf } = props;
  const groups = useMemo(() => (result?.groups ?? []).map(({ computer, hits }) => ({
    computer,
    rows: hits.flatMap((hit) => {
      const live = hit.entry.status === "exited" ? null : liveStatusOf?.(computer.slug, hit.entry.ref);
      const status = terminalGotoStatus({ live: live?.status, directory: hit.entry.status });
      if (!matchesTerminalGotoFilter(filter, status)) return [];
      const { workspaceId, tabId } = hit.entry.ref;
      const key = `${computer.slug}:${workspaceId}:${tabId}:${hit.lineNumber}`;
      return [{ key, computer, hit, address: `${computer.slug}:${hit.entry.localAddress}`, status, liveStale: live?.stale }];
    }),
  })).filter((group) => group.rows.length > 0), [result, filter, liveStatusOf]);
  const rows = useMemo(() => groups.flatMap((group) => group.rows), [groups]);
  const selectedKey = selection?.result === result ? selection?.key : rows[0]?.key;
  // A new search starts at the first result. Live facts may hide that result, but cannot select another terminal.
  if (result && selectedKey && selection?.result !== result) setSelection({ result, key: selectedKey });
  const active = rows.findIndex((row) => row.key === selectedKey);
  const header = result ? terminalSearchHeader({ matches: rows.length, searched: result.searched, total: result.total, incomplete: result.incomplete.length > 0 }) : null;

  const selectFilter = (value: TerminalGotoFilter) => {
    setFilter(value);
    setSelection(null);
  };

  const onDialogKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    props.onClose();
  };

  const onFilterKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // The filter letters apply only here, so they never consume input in the query.
    if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
    const option = TERMINAL_GOTO_FILTERS.find(({ key }) => event.key.toLowerCase() === key);
    if (option) {
      event.preventDefault();
      selectFilter(option.value);
      event.currentTarget.querySelector<HTMLButtonElement>(`[aria-keyshortcuts="${option.key.toUpperCase()}"]`)?.focus();
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const down = event.key === "ArrowDown";
      const next = down ? Math.min(active + 1, rows.length - 1) : active < 0 ? rows.length - 1 : Math.max(active - 1, 0);
      const row = rows[next];
      if (result && row) setSelection({ result, key: row.key });
    } else if (event.key === "Enter" && rows[active]) {
      event.preventDefault();
      const row = rows[active]!;
      props.onOpen({ computer: row.computer.slug, address: row.address, hit: row.hit, split: event.metaKey || event.ctrlKey });
    }
  };

  let body: ReactElement | null = null;
  if (state.phase === "loading" && state.showSkeleton && !result) {
    body = <div className="matrix-quick-terminal-search__skeleton" aria-busy="true" aria-label="Searching" />;
  } else if (result && result.searched === 0) {
    body = (
      <div className="matrix-quick-terminal-search__empty" role="status">
        No computers reachable · <button type="button" onClick={props.onRetry}>Retry</button>
      </div>
    );
  } else if (result && rows.length === 0) {
    body = <div className="matrix-quick-terminal-search__empty" role="status">{header}</div>;
  } else if (result) {
    let index = -1;
    body = (
      <div id={listId} role="listbox" aria-label="Terminals" className="matrix-quick-terminal-search__results">
        {groups.map((group) => (
          <div key={group.computer.slug} role="group" aria-label={group.computer.label}>
            <div className="matrix-quick-terminal-search__group">{group.computer.label}</div>
            {group.rows.map(({ key, hit, address, status, liveStale }) => {
              index += 1;
              const rowIndex = index;
              const stale = liveStale ?? isStatusStale(hit.entry.statusAt, now);
              return (
                <div
                  key={key}
                  id={`${listId}-${rowIndex}`}
                  role="option"
                  aria-selected={rowIndex === active}
                  aria-label={`${hit.entry.name}, ${address}, ${status ? statusLabel(status) : terminalStatusLabel(hit.entry.status)}`}
                  className="matrix-quick-terminal-search__row"
                  onPointerMove={() => { if (selectedKey !== key) setSelection({ result, key }); }}
                  onClick={(event) => props.onOpen({ computer: group.computer.slug, address, hit, split: event.metaKey || event.ctrlKey })}
                >
                  <span className="matrix-quick-terminal-search__dot" data-status={status ?? hit.entry.status} data-stale={stale ? "true" : undefined} />
                  <span className="matrix-quick-terminal-search__name"><Terminal size={14} aria-hidden="true" /> {highlightMatch(hit.entry.name, query)} · {hit.entry.agent ?? "shell"}</span>
                  <span className="matrix-terminal-address">{address}</span>
                  <span className="matrix-quick-terminal-search__machine">{hit.entry.space}</span>
                  <span className="matrix-quick-terminal-search__age">{compactAge(hit.entry.statusAt, now)}</span>
                  <span className="matrix-quick-terminal-search__line">{highlightMatch(hit.line, query)}</span>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div role="dialog" aria-label="Find terminal" className="matrix-quick-terminal-search ph-no-capture" onKeyDown={onDialogKeyDown}>
      <div className="matrix-quick-terminal-search__query">
        <Search size={16} aria-hidden="true" />
        <input
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={rows.length > 0}
          aria-controls={rows.length > 0 ? listId : undefined}
          aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
          autoFocus
          aria-label="Find terminal"
          placeholder="Find a terminal by name, address or text"
          value={query}
          onChange={(event) => { setQuery(event.target.value); setSelection(null); }}
          onKeyDown={onKeyDown}
        />
        <span>All machines · {props.computers.length}</span>
        <button type="button" aria-label="Close search" onClick={props.onClose}>esc</button>
      </div>
      <div role="group" aria-label="Terminal status" className="matrix-quick-terminal-search__filters" onKeyDown={onFilterKeyDown}>
        {TERMINAL_GOTO_FILTERS.map(({ value, label, key }) => (
          <Button key={value} tone="studio" variant={filter === value ? "secondary" : "ghost"} size="sm"
            aria-pressed={filter === value} aria-keyshortcuts={key.toUpperCase()} title={`${label} · ${key.toUpperCase()}`}
            onClick={() => selectFilter(value)}>{label}</Button>
        ))}
      </div>
      {rows.length > 0 ? <div className="matrix-quick-terminal-search__header">{header}</div> : null}
      {body}
      <div className="matrix-quick-terminal-search__footer">↵ open · {formatShortcut("Mod+Enter")} open in split · esc close</div>
    </div>
  );
}
