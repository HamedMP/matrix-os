import {
  ageLabel,
  computerCardCaption,
  computerCardStatus,
  filterCounts,
  filterLabel,
  groupSessions,
  allSessions,
  studioSubtitle,
  type SessionSection,
  type StudioSession,
} from "@matrix-os/contracts/mobile";

import { useState } from "react";

import { WebComputerCard } from "../m/ComputerCard";
import { WebSessionRow } from "../m/SessionRow";
import { useMobileShellStore, type WebMobileFilter } from "@/stores/mobile-shell-store";
import type { WebMobileData } from "./use-web-mobile-data";

function allComputersStatus({ computers, states, totals }: WebMobileData) {
  if (totals.running > 0) return { status: "working", caption: `${totals.running} running` } as const;
  if (totals.known > 0) return { status: "online", caption: "Nothing running" } as const;
  const pending = computers.some(({ id, availability }) => availability !== "unavailable" && states[id]?.kind === "loading");
  return pending ? { status: "checking", caption: "Checking…" } as const
    : { status: "offline", caption: "Can't reach computers" } as const;
}

const FILTERS: WebMobileFilter[] = ["all", "needs_you", "working", "done"];
const NO_PREFS = { pinned: new Set<string>(), archived: new Set<string>() };

/** M2 Studio on Web Mobile (`3215:294`): the same derivations as Native. */
export function StudioTab({ data, now, onOpen }: { data: WebMobileData; now: number; onOpen: (session: StudioSession) => void }) {
  const selection = useMobileShellStore((state) => state.selection);
  const filter = useMobileShellStore((state) => state.filter);
  const select = useMobileShellStore((state) => state.select);
  const setFilter = useMobileShellStore((state) => state.setFilter);
  const effective = selection === "all" || data.computers.some((c) => c.id === selection) ? selection : "all";
  const [pages, setPages] = useState<Record<string, number>>({});
  const sections = groupSessions({ computers: data.computers, states: data.states, selection: effective, filter, prefs: NO_PREFS, pages, connection: data.connection });
  const counts = filterCounts(allSessions(data.states).filter((s) => effective === "all" || s.computerId === effective));
  const labelOf = (id: string) => data.computers.find((c) => c.id === id)?.label ?? "";
  const aggregate = allComputersStatus(data);
  const subtitle = data.computers.length > 0 && aggregate.status === "offline"
    ? aggregate.caption : studioSubtitle(data.totals);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <header className="px-4 pb-2 pt-[max(env(safe-area-inset-top),12px)]">
        <h1 className="text-[30px] font-semibold leading-[41px]">Studio</h1>
        {data.loading ? null : <p data-testid="web-studio-subtitle" className="text-sm text-muted-foreground">{subtitle}</p>}
        {data.thisComputerOnly ? <p className="text-xs text-muted-foreground">This computer only</p> : null}
      </header>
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
          detailOf={(session) => [session.project, effective === "all" ? undefined : labelOf(session.computerId), session.agent ? "agent" : "shell"].filter(Boolean).join(" · ")}
          onOpen={onOpen}
          onShowMore={() => setPages((current) => ({ ...current, [section.key]: (current[section.key] ?? 1) + 1 }))}
        />
      ))}
    </div>
  );
}

function SectionNote({ section }: { section: SessionSection }) {
  if (section.state === "error") return <p role="alert" className="px-4 py-2 text-sm">Can&apos;t reach this computer.</p>;
  if (section.state === "loading") return <p className="px-4 py-2 text-xs text-muted-foreground">Checking…</p>;
  if (section.data.length > 0) return null;
  if (section.state === "offline") return <p className="px-4 py-2 text-sm text-muted-foreground">Offline. Sessions show again when it reconnects.</p>;
  return <p className="px-4 py-2 text-xs text-muted-foreground">No sessions</p>;
}

function SectionBlock({ section, updatedAt, now, detailOf, onOpen, onShowMore }: {
  section: SessionSection;
  updatedAt: number | undefined;
  now: number;
  detailOf: (session: StudioSession) => string;
  onOpen: (session: StudioSession) => void;
  onShowMore: () => void;
}) {
  // Rows kept from an earlier answer say how old they are.
  const stale = (section.state === "reconnecting" || section.state === "offline") && section.data.length > 0 && updatedAt !== undefined;
  return (
    <section aria-label={section.title}>
      <h2 className="px-4 pt-4 text-xs font-medium text-muted-foreground">{section.title}</h2>
      <SectionNote section={section} />
      {stale ? <p data-testid={`web-section-stale-${section.key}`} className="px-4 py-1 text-xs text-muted-foreground">{`${section.state === "offline" ? "Offline" : "Reconnecting"} · last updated ${ageLabel(updatedAt, now)}`}</p> : null}
      {section.data.map((session) => (
        <WebSessionRow key={session.id} session={session} dimmed={section.state === "offline"} detail={detailOf(session)} onOpen={() => onOpen(session)} />
      ))}
      {section.hiddenCount > 0 ? (
        <button type="button" onClick={onShowMore} className="min-h-11 px-4 text-sm font-medium">{`Show ${Math.min(section.hiddenCount, 50)} more`}</button>
      ) : null}
    </section>
  );
}
