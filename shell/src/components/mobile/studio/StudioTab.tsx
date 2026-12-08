import {
  ageLabel,
  computerCardCaption,
  computerCardStatus,
  filterCounts,
  filterLabel,
  filterSummaryStates,
  groupSessions,
  allSessions,
  sessionKindLabel,
  studioSubtitle,
  type SessionSection,
  type StudioSession,
} from "@matrix-os/contracts/mobile";

import { useState } from "react";

import { WebComputerCard } from "../m/ComputerCard";
import { AddGlyph, CloseGlyph, SearchGlyph } from "../m/icons";
import { WebSessionRow } from "../m/SessionRow";
import { useMobileShellStore, type WebMobileFilter } from "@/stores/mobile-shell-store";
import type { WebMobileData } from "./use-web-mobile-data";

function allComputersStatus({ computers, states, totals }: WebMobileData) {
  // M2.1: the All card's dot carries the attention colour while anything runs or needs you.
  if (totals.running > 0 || totals.needsYou > 0) return { status: "working", caption: totals.running > 0 ? `${totals.running} running` : "Nothing running" } as const;
  if (totals.known > 0) return { status: "online", caption: "Nothing running" } as const;
  const pending = computers.some(({ id, availability }) => availability !== "unavailable" && states[id]?.kind === "loading");
  return pending ? { status: "checking", caption: "Checking…" } as const
    : { status: "offline", caption: "Can't reach computers" } as const;
}

const FILTERS: WebMobileFilter[] = ["all", "needs_you", "working", "done"];
const NO_PREFS = { pinned: new Set<string>(), archived: new Set<string>() };

/** M2 Studio on Web Mobile (`3215:294`): the same derivations as Native. */
export function StudioTab({ data, now, onOpen, onNewTerminal }: {
  data: WebMobileData;
  now: number;
  onOpen: (session: StudioSession) => void;
  /** "+" (M2.1): resolves true once the new terminal is open. */
  onNewTerminal: () => Promise<boolean>;
}) {
  const selection = useMobileShellStore((state) => state.selection);
  const filter = useMobileShellStore((state) => state.filter);
  const select = useMobileShellStore((state) => state.select);
  const setFilter = useMobileShellStore((state) => state.setFilter);
  const effective = selection === "all" || data.computers.some((c) => c.id === selection) ? selection : "all";
  const [pages, setPages] = useState<Record<string, number>>({});
  const [query, setQuery] = useState<string | null>(null);
  const states = query ? filterSummaryStates(data.states, query) : data.states;
  const sections = groupSessions({ computers: data.computers, states, selection: effective, filter, prefs: NO_PREFS, pages, connection: data.connection });
  const counts = filterCounts(allSessions(states).filter((s) => effective === "all" || s.computerId === effective));
  const labelOf = (id: string) => data.computers.find((c) => c.id === id)?.label ?? "";
  const aggregate = allComputersStatus(data);
  const subtitle = data.computers.length > 0 && aggregate.status === "offline"
    ? aggregate.caption : studioSubtitle(data.totals);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <StudioHeader query={query} onQuery={setQuery} onNewTerminal={onNewTerminal} subtitle={data.loading ? null : subtitle} thisComputerOnly={data.thisComputerOnly} />
      {data.failed && data.computers.length === 0 ? (
        <div role="alert" className="mx-4 flex items-center justify-between rounded-md border border-destructive px-3 py-2 text-sm">
          Couldn&apos;t load your computers.
          <button type="button" className="min-h-11 px-2 font-medium" onClick={() => void data.refresh()}>Retry</button>
        </div>
      ) : null}
      {data.computers.length > 0 ? (
        <>
          <div className="flex gap-2 overflow-x-auto px-4 py-2" data-testid="web-computer-strip">
            <WebComputerCard title="All computers" {...aggregate} kind="all" selected={effective === "all"} onSelect={() => select("all")} />
            {data.computers.map((computer) => {
              const state = data.states[computer.id] ?? { kind: "loading" as const };
              const status = computerCardStatus(computer, state, data.connection[computer.id] ?? "connected");
              const cardStatus = status === "online" && state.kind === "loading" ? "checking" : status;
              return <WebComputerCard key={computer.id} title={computer.label} caption={computerCardCaption(status, state)} status={cardStatus} kind={computer.kind} selected={effective === computer.id} onSelect={() => select(computer.id)} />;
            })}
          </div>
          <div className="flex gap-2 overflow-x-auto px-4 pb-2">
            {FILTERS.map((entry) => (
              <button key={entry} type="button" aria-pressed={filter === entry} onClick={() => setFilter(entry)}
                className={`min-h-9 shrink-0 rounded-full border px-4 text-sm ${filter === entry ? "border-foreground bg-foreground text-background" : "border-border"}`}>
                {filterLabel(entry, counts)}
              </button>
            ))}
          </div>
        </>
      ) : !data.loading && !data.failed ? (
        <div data-testid="web-studio-empty" className="px-8 py-12 text-center">
          <p className="font-semibold">Add a computer</p>
          <p className="text-sm text-muted-foreground">Pair a Mac or start your free Matrix computer to run agents here.</p>
        </div>
      ) : null}
      {sections.map((section) => (
        <SectionBlock
          key={section.key}
          section={section}
          updatedAt={data.updatedAt[section.computerId]}
          now={now}
          detailOf={(session) => [session.project, effective === "all" ? undefined : labelOf(session.computerId), sessionKindLabel(session)].filter(Boolean).join(" · ")}
          onOpenComputer={effective === "all" ? () => select(section.computerId) : undefined}
          computerLabel={labelOf(section.computerId)}
          onOpen={onOpen}
          onShowMore={() => setPages((current) => ({ ...current, [section.key]: (current[section.key] ?? 1) + 1 }))}
        />
      ))}
    </div>
  );
}

/** M2.1 large title with Search and + on top; `query` is null while search is closed. */
function StudioHeader({ query, onQuery, onNewTerminal, subtitle, thisComputerOnly }: {
  query: string | null;
  onQuery: (query: string | null) => void;
  onNewTerminal: () => Promise<boolean>;
  subtitle: string | null;
  thisComputerOnly: boolean;
}) {
  const [creating, setCreating] = useState(false);
  const [createFailed, setCreateFailed] = useState(false);
  const newTerminal = async () => {
    setCreating(true);
    setCreateFailed(false);
    const opened = await onNewTerminal();
    setCreating(false);
    if (!opened) setCreateFailed(true);
  };
  return (
    <header className="px-4 pb-2 pt-[max(env(safe-area-inset-top),12px)]">
      <div className="-mr-2 flex h-11 items-center justify-end">
        <button type="button" aria-label={query === null ? "Search sessions" : "Close search"} onClick={() => onQuery(query === null ? "" : null)} className="flex size-11 items-center justify-center">
          {query === null ? <SearchGlyph className="size-6" aria-hidden /> : <CloseGlyph className="size-6" aria-hidden />}
        </button>
        <button type="button" aria-label="New terminal" disabled={creating} onClick={() => void newTerminal()} className="flex size-11 items-center justify-center disabled:opacity-50">
          <AddGlyph className="size-6" aria-hidden />
        </button>
      </div>
      {query !== null ? (
        <input
          type="search"
          aria-label="Search sessions"
          placeholder="Search sessions"
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          className="mb-2 h-10 w-full rounded-[10px] border border-border bg-secondary px-3 text-base"
        />
      ) : null}
      {createFailed ? <p role="alert" className="text-sm text-destructive">Couldn&apos;t start a terminal. Try again.</p> : null}
      <h1 className="text-[30px] font-semibold leading-[41px]">Studio</h1>
      {subtitle === null ? null : <p data-testid="web-studio-subtitle" className="text-sm text-muted-foreground">{subtitle}</p>}
      {thisComputerOnly ? <p className="text-xs text-muted-foreground">This computer only</p> : null}
    </header>
  );
}

function SectionNote({ section }: { section: SessionSection }) {
  if (section.state === "error") return <p role="alert" className="px-4 py-2 text-sm">Can&apos;t reach this computer.</p>;
  if (section.state === "loading") return <p className="px-4 py-2 text-xs text-muted-foreground">Checking…</p>;
  if (section.data.length > 0) return null;
  if (section.state === "offline") return <p className="px-4 py-2 text-sm text-muted-foreground">Offline. Sessions show again when it reconnects.</p>;
  return <p className="px-4 py-2 text-xs text-muted-foreground">No sessions</p>;
}

function SectionBlock({ section, updatedAt, now, detailOf, computerLabel, onOpenComputer, onOpen, onShowMore }: {
  section: SessionSection;
  updatedAt: number | undefined;
  now: number;
  detailOf: (session: StudioSession) => string;
  computerLabel: string;
  /** M2.1 "Open" on each computer group of All computers: picks that computer. */
  onOpenComputer?: () => void;
  onOpen: (session: StudioSession) => void;
  onShowMore: () => void;
}) {
  // Rows kept from an earlier answer say how old they are.
  const stale = (section.state === "reconnecting" || section.state === "offline") && section.data.length > 0 && updatedAt !== undefined;
  return (
    <section aria-label={section.title}>
      <div className="flex items-center justify-between px-4 pt-4">
        <h2 className="text-xs font-medium text-muted-foreground">{section.title}</h2>
        {onOpenComputer ? (
          <button type="button" aria-label={`Open ${computerLabel}`} onClick={onOpenComputer} className="-my-3 min-h-11 pl-4 text-sm font-medium text-foreground">Open</button>
        ) : null}
      </div>
      <SectionNote section={section} />
      {stale ? <p data-testid={`web-section-stale-${section.key}`} className="px-4 py-1 text-xs text-muted-foreground">{`${section.state === "offline" ? "Offline" : "Reconnecting"} · last updated ${ageLabel(updatedAt, now)}`}</p> : null}
      {section.data.map((session) => (
        <WebSessionRow key={session.id} session={session} dimmed={section.state === "offline"} detail={detailOf(session)} now={now} onOpen={() => onOpen(session)} />
      ))}
      {section.hiddenCount > 0 ? (
        <button type="button" onClick={onShowMore} className="min-h-11 px-4 text-sm font-medium">{`Show ${Math.min(section.hiddenCount, 50)} more`}</button>
      ) : null}
    </section>
  );
}
