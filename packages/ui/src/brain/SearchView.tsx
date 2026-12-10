import { useMemo, useRef, useState, useEffect, type KeyboardEvent, type ReactNode } from "react";
import { Search } from "lucide-react";
import type { BrainSearchResponse, BrainSearchResult } from "@matrix-os/contracts/brain";
import type { BrainClient } from "./brain-client.js";
import { SearchPreview } from "./SearchPreview.js";
import { SearchResultRow } from "./SearchResultRow.js";
import { useBrainSearch } from "./use-brain-search.js";
import { useDelayedFlag } from "./use-delayed-flag.js";

export const BRAIN_SEARCH_DEBOUNCE_MS = 120;

type ResultType = BrainSearchResult["type"];
const GROUP_LABEL: Record<ResultType, string> = { note: "Notes", chat: "Chats", file: "Files", app: "Apps" };

export interface SearchViewProps {
  client: Pick<BrainClient, "search">;
  onOpenNote(path: string): void;
  /** Opens the app that holds an app result (Notes, Todo, personal apps); omitted, app results only preview. */
  onOpenApp?: (slug: string, title: string) => void;
  nowMs: number;
  debounceMs?: number;
  /** "Ask instead": turns the query into a question. Omitted: the button is hidden. */
  onAsk?(question: string): void;
  toolbarActions?: ReactNode;
}

function unavailableLine(response: BrainSearchResponse): string | null {
  const names = response.unavailable.map((entry) => GROUP_LABEL[entry.type].toLowerCase());
  if (names.length === 0) return null;
  const list = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `${list.charAt(0).toUpperCase()}${list.slice(1)} aren't searched yet`;
}

function totalOf(response: BrainSearchResponse): number {
  return response.groups.reduce((sum, group) => sum + group.total, 0);
}

function headerLine(response: BrainSearchResponse): string {
  const total = totalOf(response);
  return `${total} ${total === 1 ? "result" : "results"} · ${Math.round(response.durationMs)} ms`;
}

function coverageLine(response: BrainSearchResponse): string {
  const searched = Object.values(response.searched).reduce((sum, count) => sum + count, 0);
  const unit = searched === (response.searched.note ?? 0) ? "note" : "item";
  return `Searched ${searched} ${unit}${searched === 1 ? "" : "s"}`;
}

function FilterChips({ response, filter, onFilter }: { response: BrainSearchResponse; filter: ResultType | "all"; onFilter(next: ResultType | "all"): void }) {
  const chip = (value: ResultType | "all", label: string) => (
    <button key={value} type="button" className={`mxb-chip${filter === value ? " mxb-chip--on" : ""}`} aria-pressed={filter === value} onClick={() => onFilter(value)}>{label}</button>
  );
  return (
    <div className="mxb-search__chips" role="group" aria-label="Filter results">
      {chip("all", `All ${totalOf(response)}`)}
      {response.groups.map((group) => chip(group.type, `${GROUP_LABEL[group.type]} ${group.total}`))}
    </div>
  );
}

interface ResultListProps {
  groups: BrainSearchResponse["groups"];
  selectedId: string | null;
  nowMs: number;
  onSelect(id: string): void;
  onOpenResult(result: BrainSearchResult): void;
}

function ResultList({ groups, selectedId, nowMs, onSelect, onOpenResult }: ResultListProps) {
  return (
    <>
      {groups.map((group) => (
        <section key={group.type} aria-label={GROUP_LABEL[group.type]}>
          <h3 className="mxb-search__group">{GROUP_LABEL[group.type]}</h3>
          <ul className="mxb-search__list">
            {group.results.map((result) => (
              <SearchResultRow key={result.id} result={result} selected={result.id === selectedId} nowMs={nowMs}
                onSelect={() => onSelect(result.id)} onOpen={() => onOpenResult(result)} />
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

/** The result id the arrow keys move to, or null when the key does nothing. */
function moveSelection(flat: readonly BrainSearchResult[], selected: BrainSearchResult | null, key: string): string | null {
  if (key !== "ArrowDown" && key !== "ArrowUp") return null;
  const index = selected ? flat.indexOf(selected) : -1;
  return flat[Math.max(0, Math.min(flat.length - 1, index + (key === "ArrowDown" ? 1 : -1)))]?.id ?? null;
}

interface ResultsAreaProps extends ResultListProps {
  response: BrainSearchResponse | null;
  hasQuery: boolean;
  pending: boolean;
  error: string | null;
}

function ResultsArea({ response, hasQuery, pending, error, ...list }: ResultsAreaProps) {
  const showSkeleton = useDelayedFlag(pending && !response);
  const empty = response !== null && hasQuery && response.groups.length === 0 && !pending;
  const missing = response && hasQuery ? unavailableLine(response) : null;
  return (
    <div className="mxb-search__results" aria-busy={pending}>
      {error && <p className="mxb-search__note mxb-search__note--error" role="alert">{error}</p>}
      {!hasQuery && <p className="mxb-search__note">Search notes in ~/brain. Results show where each match lives.</p>}
      {showSkeleton && <div className="mxb-skeleton" />}
      {empty && <p className="mxb-search__note">Nothing in your brain matches “{response.query}”.</p>}
      <ResultList {...list} />
      {response && hasQuery && (
        <p className="mxb-search__note mxb-search__note--quiet">
          <span>{coverageLine(response)}</span>{missing && <span>{missing}</span>}
        </p>
      )}
    </div>
  );
}

/** Search your brain as you type. Earlier results stay until newer ones arrive; counts are the true ones. */
export function SearchView({ client, onOpenNote, onOpenApp, nowMs, debounceMs = BRAIN_SEARCH_DEBOUNCE_MS, onAsk, toolbarActions }: SearchViewProps) {
  const openResult = (result: BrainSearchResult) => {
    if (result.path) onOpenNote(result.path);
    else if (result.appSlug && onOpenApp) onOpenApp(result.appSlug, result.source.label);
  };
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filter, setFilter] = useState<ResultType | "all">("all");
  const inputRef = useRef<HTMLInputElement>(null);
  const { response, pending, error } = useBrainSearch(client, query, debounceMs);
  useEffect(() => { inputRef.current?.focus(); }, []);

  const groups = useMemo(() => (response?.groups ?? []).filter((group) => filter === "all" || group.type === filter), [response, filter]);
  const flat = useMemo(() => groups.flatMap((group) => group.results), [groups]);
  const selected = flat.find((result) => result.id === selectedId) ?? flat[0] ?? null;

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && selected && (selected.path || (selected.appSlug && onOpenApp))) {
      event.preventDefault();
      openResult(selected);
      return;
    }
    const next = moveSelection(flat, selected, event.key);
    if (next === null) return;
    event.preventDefault();
    setSelectedId(next);
  };

  return (
    <section className="mxb-search" aria-label="Search your brain">
      <header className="mxb-search__bar">
        <Search size={18} aria-hidden="true" className="mxb-search__icon" />
        <input
          ref={inputRef} className="mxb-search__input" value={query} placeholder="Search your brain"
          aria-label="Search your brain" onChange={(event) => setQuery(event.target.value)} onKeyDown={onKeyDown} maxLength={500}
        />
        {response && <span className="mxb-search__count" role="status">{headerLine(response)}</span>}
        {onAsk && (
          <button type="button" className="mxb-button" disabled={!query.trim()} onClick={() => onAsk(query)} title="Ask your brain this as a question">Ask instead</button>
        )}
        {toolbarActions && <div className="mxb-search__actions">{toolbarActions}</div>}
      </header>
      {response && response.groups.length > 0 && <FilterChips response={response} filter={filter} onFilter={setFilter} />}
      <div className="mxb-search__body">
        <ResultsArea response={response} hasQuery={query.trim() !== ""} pending={pending} error={error}
          groups={groups} selectedId={selected?.id ?? null} nowMs={nowMs} onSelect={setSelectedId} onOpenResult={openResult} />
        <SearchPreview result={selected} nowMs={nowMs} onOpen={onOpenNote} onOpenApp={onOpenApp} />
      </div>
    </section>
  );
}
