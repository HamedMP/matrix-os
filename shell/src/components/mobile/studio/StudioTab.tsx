import {
  ageLabel,
  computerCardCaption,
  computerCardStatus,
  computerLoadFailed,
  filterCounts,
  filterLabel,
  filterSummaryStates,
  groupSessions,
  allSessions,
  offlineRowDetail,
  phoneOfflineView,
  sessionKindLabel,
  studioSubtitle,
  type SessionSection,
  type StudioSession,
} from "@matrix-os/contracts/mobile";

import { useState } from "react";

import { Button } from "@/components/ui/button";

import { WebComputerCard } from "../m/ComputerCard";
import { AddGlyph, CloseGlyph, SearchGlyph } from "../m/icons";
import { WebSessionRow } from "../m/SessionRow";
import { useMobileShellStore, type WebMobileFilter } from "@/stores/mobile-shell-store";
import type { WebMobileData } from "./use-web-mobile-data";
import { WebOwnComputerChoice } from "./WebOwnComputerChoice";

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
export function StudioTab({ data, now, onOpen, onNewSession, onAddComputer }: {
  data: WebMobileData;
  now: number;
  onOpen: (session: StudioSession) => void;
  /** "+" (M2.1): opens the New session sheet (M2.11). */
  onNewSession: () => void;
  /** M1.5 with no computer: opens pairing (M19). */
  onAddComputer: () => void;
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
  // M2.12: with the browser offline, keep the last known state and say how old it is.
  const lastUpdateAt = Object.values(data.updatedAt).reduce<number | null>((latest, at) => (latest === null || at > latest ? at : latest), null);
  const offlineView = data.online === false ? phoneOfflineView(lastUpdateAt, now) : null;
  const subtitle = offlineView ? offlineView.subtitle
    : data.computers.length > 0 && aggregate.status === "offline" ? aggregate.caption : studioSubtitle(data.totals);
  const detailOf = (session: StudioSession) => {
    const detail = [session.project, effective === "all" ? undefined : labelOf(session.computerId), sessionKindLabel(session)].filter(Boolean).join(" · ");
    return offlineView ? offlineRowDetail(session, detail, lastUpdateAt, now) : detail;
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <StudioHeader query={query} onQuery={setQuery} onNewSession={onNewSession} subtitle={data.loading && !offlineView ? null : subtitle} thisComputerOnly={data.thisComputerOnly} />
      {offlineView ? (
        <div role="status" data-testid="web-studio-phone-offline" className="mx-4 my-1 flex items-center justify-between rounded-md bg-secondary px-3 py-2 text-sm">
          {offlineView.banner}
          <Button variant="ghost" className="min-h-11" onClick={() => void data.refresh()}>Retry</Button>
        </div>
      ) : null}
      {data.failed && data.computers.length === 0 && !offlineView ? (
        <div role="alert" className="mx-4 flex items-center justify-between rounded-md border border-destructive px-3 py-2 text-sm">
          Couldn&apos;t load your computers.
          <Button variant="ghost" className="min-h-11" onClick={() => void data.refresh()}>Retry</Button>
        </div>
      ) : null}
      {data.computers.length > 0 ? (
        <>
          <div className="flex shrink-0 gap-2 overflow-x-auto px-4 py-2" data-testid="web-computer-strip">
            <WebComputerCard title="All computers" {...aggregate} kind="all" selected={effective === "all"} onSelect={() => select("all")} />
            {data.computers.map((computer) => {
              const state = data.states[computer.id] ?? { kind: "loading" as const };
              const status = computerCardStatus(computer, state, data.connection[computer.id] ?? "connected");
              const cardStatus = status === "online" && state.kind === "loading" ? "checking" : status;
              return <WebComputerCard key={computer.id} title={computer.label} caption={computerCardCaption(status, state)} status={cardStatus} kind={computer.kind} selected={effective === computer.id} onSelect={() => select(computer.id)} />;
            })}
          </div>
          <div className="flex shrink-0 gap-2 overflow-x-auto px-4 pb-2" data-testid="web-filter-chips">
            {FILTERS.map((entry) => (
              <button key={entry} type="button" aria-pressed={filter === entry} onClick={() => setFilter(entry)}
                className={`min-h-9 shrink-0 rounded-full border px-4 text-sm ${filter === entry ? "border-foreground bg-foreground text-background" : "border-border"}`}>
                {filterLabel(entry, counts)}
              </button>
            ))}
          </div>
        </>
      ) : !data.loading && !data.failed ? (
        // M1.5: own compute first; a Matrix cloud computer is not offered (Hamed, 2026-12-09).
        <WebOwnComputerChoice onAddComputer={onAddComputer} />
      ) : null}
      {sections.map((section) => (
        <SectionBlock
          key={section.key}
          section={section}
          updatedAt={data.updatedAt[section.computerId]}
          now={now}
          detailOf={detailOf}
          onOpenComputer={effective === "all" ? () => select(section.computerId) : undefined}
          computerLabel={labelOf(section.computerId)}
          onOpen={onOpen}
          onRetry={() => void data.refresh()}
          onShowMore={() => setPages((current) => ({ ...current, [section.key]: (current[section.key] ?? 1) + 1 }))}
        />
      ))}
    </div>
  );
}

/** M2.1 large title with Search and + on top; `query` is null while search is closed. */
function StudioHeader({ query, onQuery, onNewSession, subtitle, thisComputerOnly }: {
  query: string | null;
  onQuery: (query: string | null) => void;
  onNewSession: () => void;
  subtitle: string | null;
  thisComputerOnly: boolean;
}) {
  return (
    <header className="px-4 pb-2 pt-[max(env(safe-area-inset-top),12px)]">
      <div className="-mr-2 flex h-11 items-center justify-end">
        <button type="button" aria-label={query === null ? "Search sessions" : "Close search"} onClick={() => onQuery(query === null ? "" : null)} className="flex size-11 items-center justify-center">
          {query === null ? <SearchGlyph className="size-6" aria-hidden /> : <CloseGlyph className="size-6" aria-hidden />}
        </button>
        <button type="button" aria-label="New session" onClick={onNewSession} className="flex size-11 items-center justify-center">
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
      <h1 className="text-[30px] font-semibold leading-[41px]">Studio</h1>
      {subtitle === null ? null : <p data-testid="web-studio-subtitle" className="text-sm text-muted-foreground">{subtitle}</p>}
      {thisComputerOnly ? <p className="text-xs text-muted-foreground">This computer only</p> : null}
    </header>
  );
}

function SectionNote({ section, onRetry }: { section: SessionSection; onRetry: () => void }) {
  if (section.state === "error") {
    return (
      <div role="alert" className="mt-2 flex items-center justify-between bg-destructive/10 px-4 py-1 text-sm text-destructive">
        {computerLoadFailed(section.title)}
        <Button variant="ghost" className="min-h-11 text-foreground" onClick={onRetry}>Retry</Button>
      </div>
    );
  }
  if (section.state === "loading") return <p className="px-4 py-2 text-xs text-muted-foreground">Checking…</p>;
  if (section.data.length > 0) return null;
  if (section.state === "offline") return <p className="px-4 py-2 text-sm text-muted-foreground">Offline. Sessions show again when it reconnects.</p>;
  return <p className="px-4 py-2 text-xs text-muted-foreground">No sessions</p>;
}

function SectionBlock({ section, updatedAt, now, detailOf, computerLabel, onOpenComputer, onOpen, onShowMore, onRetry }: {
  section: SessionSection;
  updatedAt: number | undefined;
  now: number;
  detailOf: (session: StudioSession) => string;
  computerLabel: string;
  /** M2.1 "Open" on each computer group of All computers: picks that computer. */
  onOpenComputer?: () => void;
  onOpen: (session: StudioSession) => void;
  onShowMore: () => void;
  onRetry: () => void;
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
      <SectionNote section={section} onRetry={onRetry} />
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
