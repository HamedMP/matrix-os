// ⌘⇧F "Search all terminal output" (spec 2772 S4, S5; Figma 3c.5 3039:6278).
// Filters: all computers or one, last 24 h, agents only. Each hit shows status,
// name, "<space> › tab <n> · line <n>", machine and the matching line; the
// preview shows ±3 lines with line numbers. Enter attaches and scrolls there.
import { useMemo, useState, type KeyboardEvent, type ReactElement } from "react";
import type { TerminalSearchHit } from "@matrix-os/contracts/terminal-search";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select";
import { compactAge, isStatusStale, terminalStatusLabel } from "./address-status";
import { createFanoutCache, useFanoutSearch, type FanoutCache, type SearchComputer } from "./use-fanout-search";

export interface SearchAllOpen {
  computer: string;
  address: string;
  hit: TerminalSearchHit;
  /** Scroll the attached terminal to this line ("↵ open at line"). */
  line: number;
}

interface Row { computer: { slug: string; label: string }; hit: TerminalSearchHit; lastSeenAt?: string }

const DAY_MS = 24 * 60 * 60 * 1_000;

function highlight(line: string, query: string): ReactElement {
  const at = query ? line.toLowerCase().indexOf(query.toLowerCase()) : -1;
  if (at < 0) return <>{line}</>;
  return <>{line.slice(0, at)}<mark>{line.slice(at, at + query.length)}</mark>{line.slice(at + query.length)}</>;
}

export function SearchAllPanel(props: {
  computers: readonly SearchComputer[];
  onOpen(target: SearchAllOpen): void;
  onClose(): void;
  onRetry?(): void;
  initialQuery?: string;
  now?: number;
  cache?: FanoutCache;
}): ReactElement {
  const [query, setQuery] = useState(props.initialQuery ?? "");
  const [computer, setComputer] = useState<string>("all");
  const [lastDay, setLastDay] = useState(false);
  const [agentsOnly, setAgentsOnly] = useState(false);
  const [selected, setSelected] = useState(0);
  const [fallbackCache] = useState(createFanoutCache);
  const now = props.now ?? Date.now();
  const scoped = useMemo(() => (computer === "all" ? props.computers : props.computers.filter((entry) => entry.slug === computer)), [props.computers, computer]);
  const since = useMemo(() => (lastDay ? new Date(Math.floor(now / 60_000) * 60_000 - DAY_MS).toISOString() : undefined), [lastDay, now]);
  const state = useFanoutSearch(scoped, query, 150, {
    filters: { ...(since ? { since } : {}), ...(agentsOnly ? { agentsOnly } : {}) },
    cache: props.cache ?? fallbackCache,
  });
  const result = state.phase === "done" ? state.result : state.phase === "loading" ? state.previous : null;
  const rows = useMemo<Row[]>(() => (result?.groups ?? []).flatMap((group) => group.hits.map((hit) => ({
    computer: group.computer, hit, ...(group.lastSeenAt ? { lastSeenAt: group.lastSeenAt } : {}),
  }))), [result]);
  const active = Math.min(selected, Math.max(0, rows.length - 1));
  const current = rows[active];
  const anyOffline = rows.some((row) => row.lastSeenAt);

  const open = (row: Row) => props.onOpen({
    computer: row.computer.slug, address: `${row.computer.slug}:${row.hit.entry.localAddress}`, hit: row.hit, line: row.hit.lineNumber,
  });
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") { event.preventDefault(); setSelected(Math.min(active + 1, rows.length - 1)); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setSelected(Math.max(active - 1, 0)); }
    else if (event.key === "Escape") { event.preventDefault(); props.onClose(); }
    else if (event.key === "Enter" && current) { event.preventDefault(); open(current); }
  };

  let body: ReactElement;
  if (state.phase === "idle") {
    body = <div className="matrix-search-all__empty">Search the text of every terminal on every computer.</div>;
  } else if (state.phase === "loading" && state.showSkeleton && !result) {
    body = <div className="matrix-quick-terminal-search__skeleton" aria-busy="true" aria-label="Searching" />;
  } else if (result && result.searched === 0 && rows.length === 0) {
    body = <div className="matrix-search-all__empty" role="status">No computers reachable · <button type="button" onClick={props.onRetry}>Retry</button></div>;
  } else if (result && rows.length === 0) {
    body = <div className="matrix-search-all__empty" role="status">{result.header}</div>;
  } else {
    body = (
      <div className="matrix-search-all__body">
        <div role="listbox" aria-label="Matches" className="matrix-search-all__results">
          {rows.map((row, index) => {
            const stale = row.lastSeenAt !== undefined || isStatusStale(row.hit.entry.statusAt, now);
            return (
              <div
                key={`${row.computer.slug}:${row.hit.entry.localAddress}:${row.hit.lineNumber}`}
                role="option"
                aria-selected={index === active}
                aria-label={`${row.hit.entry.name}, ${row.hit.entry.space} tab ${row.hit.entry.number} line ${row.hit.lineNumber}, ${row.computer.label}`}
                className="matrix-quick-terminal-search__row"
                onPointerEnter={() => setSelected(index)}
                onClick={() => open(row)}
              >
                <span className="matrix-quick-terminal-search__dot" data-status={row.hit.entry.status} data-stale={stale ? "true" : undefined} />
                <span className="matrix-quick-terminal-search__name">{row.hit.entry.name}</span>
                <span className="matrix-terminal-address">{row.hit.entry.space} › tab {row.hit.entry.number} · line {row.hit.lineNumber}</span>
                <span className="matrix-quick-terminal-search__machine">{row.computer.label}</span>
                <span className="matrix-quick-terminal-search__age">
                  {row.lastSeenAt ? `last seen ${compactAge(row.lastSeenAt, now)}` : terminalStatusLabel(row.hit.entry.status)}
                </span>
                <span className="matrix-quick-terminal-search__line">{highlight(row.hit.line, query.trim())}</span>
              </div>
            );
          })}
        </div>
        {current ? (
          <pre className="matrix-search-all__preview" aria-label="Preview">
            {[
              ...current.hit.before.map((text, i) => ({ number: current.hit.lineNumber - current.hit.before.length + i, text, hit: false })),
              { number: current.hit.lineNumber, text: current.hit.line, hit: true },
              ...current.hit.after.map((text, i) => ({ number: current.hit.lineNumber + 1 + i, text, hit: false })),
            ].map((line) => (
              <div key={line.number} data-hit={line.hit ? "true" : undefined}>
                <span className="matrix-search-all__lineno">{line.number}</span>{line.hit ? highlight(line.text, query.trim()) : line.text}
              </div>
            ))}
          </pre>
        ) : null}
      </div>
    );
  }

  return (
    <div role="dialog" aria-label="Search all terminal output" className="matrix-quick-terminal-search matrix-search-all ph-no-capture">
      <input
        autoFocus
        aria-label="Search all terminal output"
        placeholder="Search all terminal output"
        value={query}
        onChange={(event) => { setQuery(event.target.value); setSelected(0); }}
        onKeyDown={onKeyDown}
      />
      <div className="matrix-search-all__filters" role="group" aria-label="Filters">
        <Select value={computer} onValueChange={setComputer}>
          <SelectTrigger aria-label="Computer" size="sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="ph-no-capture" position="popper" align="start" sideOffset={4}>
            <SelectItem value="all">All computers</SelectItem>
            {props.computers.map((entry) => <SelectItem key={entry.slug} value={entry.slug}>{entry.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <label><input type="checkbox" checked={lastDay} onChange={(event) => setLastDay(event.target.checked)} /> Last 24 h</label>
        <label><input type="checkbox" checked={agentsOnly} onChange={(event) => setAgentsOnly(event.target.checked)} /> Agents only</label>
      </div>
      {result && rows.length > 0 ? <div className="matrix-quick-terminal-search__header">{result.header}</div> : null}
      {body}
      <div className="matrix-quick-terminal-search__footer">
        {anyOffline ? "Offline computers show their last synced output · " : ""}↵ open at line · esc close
      </div>
    </div>
  );
}
