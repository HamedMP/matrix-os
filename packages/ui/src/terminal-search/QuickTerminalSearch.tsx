// ⌘P "Find terminal" (spec 2772 S2, S4; Figma 6.7 3071:23574). Results are
// grouped by computer; Enter attaches, ⌘Enter opens in a split.
import { useMemo, useState, type KeyboardEvent, type ReactElement } from "react";
import type { TerminalSearchHit } from "@matrix-os/contracts/terminal-search";
import { compactAge, isStatusStale, terminalStatusLabel } from "./address-status";
import { useFanoutSearch, type SearchComputer } from "./use-fanout-search";

export interface QuickTerminalSearchOpen {
  computer: string;
  address: string;
  hit: TerminalSearchHit;
  split: boolean;
}

interface Row { computer: { slug: string; label: string }; hit: TerminalSearchHit; address: string }

export function QuickTerminalSearch(props: {
  computers: readonly SearchComputer[];
  onOpen(target: QuickTerminalSearchOpen): void;
  onClose(): void;
  onRetry?(): void;
  now?: number;
}): ReactElement {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const state = useFanoutSearch(props.computers, query);
  const now = props.now ?? Date.now();
  const result = state.phase === "done" ? state.result : state.phase === "loading" ? state.previous : null;
  const rows = useMemo<Row[]>(() => (result?.groups ?? []).flatMap((group) => group.hits.map((hit) => ({
    computer: group.computer, hit, address: `${group.computer.slug}:${hit.entry.localAddress}`,
  }))), [result]);
  const active = Math.min(selected, Math.max(0, rows.length - 1));

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") { event.preventDefault(); setSelected(Math.min(active + 1, rows.length - 1)); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setSelected(Math.max(active - 1, 0)); }
    else if (event.key === "Escape") { event.preventDefault(); props.onClose(); }
    else if (event.key === "Enter" && rows[active]) {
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
  } else if (result && result.matches === 0) {
    body = <div className="matrix-quick-terminal-search__empty" role="status">{result.header}</div>;
  } else if (result) {
    let index = -1;
    body = (
      <div role="listbox" aria-label="Terminals" className="matrix-quick-terminal-search__results">
        {result.groups.map((group) => (
          <div key={group.computer.slug} role="group" aria-label={group.computer.label}>
            <div className="matrix-quick-terminal-search__group">{group.computer.label}</div>
            {group.hits.map((hit) => {
              index += 1;
              const rowIndex = index;
              const address = `${group.computer.slug}:${hit.entry.localAddress}`;
              const stale = isStatusStale(hit.entry.statusAt, now);
              return (
                <div
                  key={`${address}:${hit.lineNumber}`}
                  role="option"
                  aria-selected={rowIndex === active}
                  aria-label={`${hit.entry.name}, ${address}, ${terminalStatusLabel(hit.entry.status)}`}
                  className="matrix-quick-terminal-search__row"
                  onPointerEnter={() => setSelected(rowIndex)}
                  onClick={(event) => props.onOpen({ computer: group.computer.slug, address, hit, split: event.metaKey || event.ctrlKey })}
                >
                  <span className="matrix-quick-terminal-search__dot" data-status={hit.entry.status} data-stale={stale ? "true" : undefined} />
                  <span className="matrix-quick-terminal-search__name">{hit.entry.name}</span>
                  <span className="matrix-terminal-address">{address}</span>
                  <span className="matrix-quick-terminal-search__machine">{group.computer.label}</span>
                  <span className="matrix-quick-terminal-search__age">{compactAge(hit.entry.statusAt, now)}</span>
                  <span className="matrix-quick-terminal-search__line">{hit.line}</span>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div role="dialog" aria-label="Find terminal" className="matrix-quick-terminal-search">
      <input
        autoFocus
        aria-label="Find terminal"
        placeholder="Find a terminal by name, address or text"
        value={query}
        onChange={(event) => { setQuery(event.target.value); setSelected(0); }}
        onKeyDown={onKeyDown}
      />
      {result && result.matches > 0 ? <div className="matrix-quick-terminal-search__header">{result.header}</div> : null}
      {body}
      <div className="matrix-quick-terminal-search__footer">↵ open · ⌘↵ open in split · esc close</div>
    </div>
  );
}
