import { Laptop, Search, Server } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { openTerminal } from "@/features/terminals/actions";
import { computerSlug } from "@/features/terminals/picker-model";
import { useClient } from "@/platform/client";
import { fixtureActive } from "@/platform/launch";
import { shellContext } from "@/platform/shell-context";
import { useComputers } from "@/platform/use-computers";
import { cx, FilterChip, Icon, Kbd, MachineChip, StatusGlyph } from "@matrix-os/studio-ui";
import { searchOutput } from "./api";
import { FIXTURE_ANSWERS, FIXTURE_COMPUTERS, FIXTURE_QUERY } from "./fixtures";
import { hitStatus, lineLabel, mergeHits, searchSummary, sinceDayAgo, splitMatch, type ComputerAnswer, type OutputRow } from "./model";
import { useOutputSearch } from "./store";

const DEBOUNCE_MS = 250;
const FIXTURE_ORDER = ["build-server", "primary", "this-mac"];

/** Dev builds only (captures without typing): `?outputSearch=<text>` starts with that query. */
function initialQuery(): string {
  if (!import.meta.env.DEV || typeof location === "undefined") return "";
  const value = new URLSearchParams(location.search).get("outputSearch") ?? "";
  return value === "1" ? "" : value.slice(0, 128);
}

/** Always mounted; renders while open. */
export function OutputSearchOverlay() {
  const open = useOutputSearch((state) => state.open);
  if (!open) return null;
  return <OutputSearch onClose={() => useOutputSearch.getState().setOpen(false)} />;
}

/**
 * Search all terminal output (3c.5 `3039:6278`): one literal query over every computer's terminal text,
 * with computer, Last 24 h and Agents only filters, and the matched line's neighbours on the right.
 */
function OutputSearch({ onClose }: { onClose(): void }) {
  const client = useClient();
  const fixture = fixtureActive("figma");
  const { computers: inventory } = useComputers();
  // This Mac's terminals live in the desktop app, not on a gateway: only computers with a gateway are searched.
  const computers = useMemo(() => (fixture ? FIXTURE_COMPUTERS.map((c) => ({ ...c, kind: c.slot === "this-mac" ? "this-mac" : "cloud", health: "online" }))
    : inventory.filter((c) => c.kind !== "this-mac" && c.health !== "offline")), [fixture, inventory]);
  const [query, setQuery] = useState(fixture ? FIXTURE_QUERY : initialQuery());
  const [computer, setComputer] = useState("all");
  const [lastDay, setLastDay] = useState(false);
  const [agentsOnly, setAgentsOnly] = useState(false);
  const [answers, setAnswers] = useState<Record<string, ComputerAnswer>>(fixture ? FIXTURE_ANSWERS : {});
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const previous = document.activeElement;
    input.current?.focus();
    return () => { if (previous instanceof HTMLElement) previous.focus({ preventScroll: true }); };
  }, []);

  useEffect(() => {
    if (fixture) return undefined;
    const q = query.trim();
    if (q.length < 2) { setAnswers({}); return undefined; }
    const abort = new AbortController();
    const timer = setTimeout(() => {
      setAnswers({});
      for (const target of computers) {
        searchOutput(client, target.slot, { q, computer: computerSlug(target.label, target.slot), ...(lastDay ? { since: sinceDayAgo(new Date()) } : {}), ...(agentsOnly ? { agentsOnly: true } : {}) }, abort.signal)
          .then((result) => setAnswers((all) => ({ ...all, [target.slot]: { state: "ok", hits: result.hits, partial: result.partial } })))
          .catch((error: unknown) => {
            if (abort.signal.aborted) return;
            console.warn("[terminal-search] search unavailable", target.slot, error instanceof Error ? error.name : "UnknownError");
            setAnswers((all) => ({ ...all, [target.slot]: { state: "error" } }));
          });
      }
    }, DEBOUNCE_MS);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [client, computers, query, lastDay, agentsOnly, fixture]);

  const order = fixture ? FIXTURE_ORDER : computers.map((c) => c.slot);
  const rows = useMemo(() => mergeHits(answers, order, computer), [answers, order, computer]);
  const asked = query.trim().length >= 2;
  const summary = asked && Object.keys(answers).length ? searchSummary(answers, computers.length) : "";
  const current = rows[Math.min(index, Math.max(rows.length - 1, 0))];
  const labelOf = (slot: string) => computers.find((c) => c.slot === slot)?.label ?? slot;
  useEffect(() => setIndex(0), [query, computer, lastDay, agentsOnly]);
  useEffect(() => { list.current?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.scrollIntoView({ block: "nearest" }); }, [index]);

  const choose = (row: OutputRow | undefined) => {
    if (!row || fixture) return;
    onClose();
    const ctx = shellContext(client);
    ctx.setRail("studio");
    openTerminal(ctx, { computer: row.slot, workspaceId: row.hit.entry.ref.workspaceId, tabId: row.hit.entry.ref.tabId });
  };

  return (
    <div className="fixed inset-0 z-[65] flex items-start justify-center bg-overlay-scrim pt-[110px] animate-fade-in" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Search all terminal output"
        className="flex h-[600px] max-h-[calc(100vh-150px)] w-[1040px] max-w-[calc(100vw-48px)] flex-col overflow-hidden rounded-xl border border-border-default bg-surface-raised shadow-[var(--shadow-dialog)] animate-rise-in"
        onKeyDown={(event) => {
          if (event.key === "Escape") { event.preventDefault(); onClose(); }
          else if (event.key === "ArrowDown") { event.preventDefault(); setIndex((value) => Math.min(value + 1, rows.length - 1)); }
          else if (event.key === "ArrowUp") { event.preventDefault(); setIndex((value) => Math.max(value - 1, 0)); }
          else if (event.key === "Enter") { event.preventDefault(); choose(current); }
        }}
      >
        <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-border-default px-4">
          <Icon icon={Search} size={16} className="shrink-0 text-text-muted" />
          <input
            ref={input}
            value={query}
            onChange={(event) => setQuery(event.target.value.slice(0, 128))}
            placeholder="Search every terminal's output"
            aria-label="Search every terminal's output"
            role="combobox"
            aria-expanded="true"
            aria-controls="output-search-results"
            className="min-w-0 flex-1 bg-transparent text-[15px] leading-5 text-text-primary caret-text-primary outline-none placeholder:text-text-faint"
          />
          {summary ? <span className="type-caption shrink-0 text-text-faint">{summary}</span> : null}
          <Kbd>esc</Kbd>
        </div>
        <div className="flex h-12 shrink-0 items-center gap-1.5 border-b border-border-default px-3.5">
          <FilterChip variant="outline" label="All computers" selected={computer === "all"} onClick={() => setComputer("all")} />
          {computers.map((c) => <FilterChip key={c.slot} variant="outline" label={c.label} selected={computer === c.slot} onClick={() => setComputer(c.slot)} />)}
          <span className="min-w-0 flex-1" />
          <FilterChip variant="outline" label="Last 24 h" selected={lastDay} aria-pressed={lastDay} onClick={() => setLastDay((value) => !value)} />
          <FilterChip variant="outline" label="Agents only" selected={agentsOnly} aria-pressed={agentsOnly} onClick={() => setAgentsOnly((value) => !value)} />
        </div>
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_420px]">
          <div ref={list} id="output-search-results" role="listbox" aria-label="Matches" className="min-h-0 overflow-y-auto border-r border-border-default p-1.5">
            {rows.length === 0 ? (
              <p className="type-small m-0 px-2.5 py-3 text-text-muted">
                {!asked ? "Type at least two characters. Searches the text in every terminal on your computers." : summary.startsWith("No computers") ? "Your computers didn't answer. Try again in a moment." : summary ? "No terminal printed that." : "Searching…"}
              </p>
            ) : rows.map((row, at) => {
              const [before, match, after] = splitMatch(row.hit.line, query);
              const entry = row.hit.entry;
              const offline = computers.find((c) => c.slot === row.slot)?.kind === "this-mac";
              return (
                <div key={row.key} data-index={at} role="option" tabIndex={-1} aria-selected={at === index} onPointerMove={() => setIndex(at)} onClick={() => choose(row)}
                  className={cx("flex cursor-default flex-col gap-1.5 rounded-md px-2.5 py-2", at === index && "bg-surface-hover")}>
                  <div className="flex min-w-0 items-center gap-2.5">
                    <StatusGlyph status={hitStatus(entry.status)} />
                    <span className="type-body-medium shrink-0 text-text-primary">{entry.agent ? `${entry.name} · ${entry.agent}` : entry.name}</span>
                    <span className="type-mono min-w-0 truncate text-text-faint">{`${entry.space} › tab ${entry.number} · ${lineLabel(row.hit.lineNumber)}`}</span>
                    <span className="min-w-0 flex-1" />
                    <MachineChip name={labelOf(row.slot)} icon={offline ? Laptop : Server} />
                  </div>
                  <div className="type-mono truncate pl-6 text-text-muted">{before}<span className="text-status-failed">{match}</span>{after}</div>
                </div>
              );
            })}
          </div>
          <div className="min-h-0 overflow-y-auto px-3.5 py-3">
            {current ? <Context row={current} query={query} computerLabel={labelOf(current.slot)} /> : null}
          </div>
        </div>
        <div className="flex h-8 shrink-0 items-center gap-3 border-t border-border-default px-3.5">
          <span className="type-caption text-text-faint">↵ open the terminal</span>
          <span className="flex-1" />
          <span className="type-caption truncate text-text-faint">Searches the text each computer keeps for its terminals</span>
        </div>
      </div>
    </div>
  );
}

function Context({ row, query, computerLabel }: { row: OutputRow; query: string; computerLabel: string }) {
  const { hit } = row;
  const first = hit.lineNumber - hit.before.length;
  const lines = [...hit.before, hit.line, ...hit.after];
  return (
    <div className="flex flex-col gap-2">
      <span className="type-caption text-text-faint">{`${hit.entry.agent ? `${hit.entry.name} · ${hit.entry.agent}` : hit.entry.name} — ${computerLabel}`}</span>
      <div className="flex flex-col">
        {lines.map((line, offset) => {
          const number = first + offset;
          const isHit = number === hit.lineNumber;
          const [before, match, after] = isHit ? splitMatch(line, query) : [line, "", ""];
          return (
            <div key={number} className={cx("type-mono flex gap-3 rounded-sm px-1 leading-[18px]", isHit ? "bg-tint-needs-you text-text-primary" : "text-text-muted")}>
              <span className="w-12 shrink-0 text-right text-text-faint">{number.toLocaleString("en-US")}</span>
              <span className="min-w-0 truncate whitespace-pre">{before}{match ? <span className="text-status-failed">{match}</span> : null}{after}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
