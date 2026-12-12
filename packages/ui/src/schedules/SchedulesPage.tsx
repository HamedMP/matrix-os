import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ListFilter, RefreshCw } from "lucide-react";
import type { Schedule, ScheduleClient, ScheduleComputer, ScheduleRun } from "@matrix-os/contracts/schedules";
import { Button } from "../Button.js";
import { Input } from "../Input.js";
import { IconButton } from "../studio/primitives/IconButton.js";
import { PageTabs } from "../studio/primitives/PageTab.js";
import { Menu } from "../studio/shell/Menu.js";
import { SchedulePageHeader } from "./SchedulePageHeader.js";
import { SimpleLoadError } from "../simple-mode/SimpleLoadStates.js";
import { useSimpleData, type SimpleLoad } from "../simple-mode/use-simple-data.js";
import { filterRuns, filterSchedules, SCHEDULE_FILTERS, type ScheduleFilter } from "./schedule-filters.js";
import { LaptopNote, RunRow, ScheduleRow, type TimeContext } from "./ScheduleRows.js";

type Tab = "schedules" | "runs";
const TABS = [{ id: "schedules", label: "Schedules" }, { id: "runs", label: "Runs" }] as const;
const NO_SCHEDULES: Schedule[] = [];
const NO_RUNS: ScheduleRun[] = [];

export interface SchedulesPageProps {
  client: ScheduleClient;
  onBack: () => void;
  /** Opens a run's chat, terminal tab or logs (WS-4 run API). */
  onOpenRun: (run: ScheduleRun) => void;
  canOpenRun?: (run: ScheduleRun) => boolean;
  now?: () => Date;
  timeZone?: string;
}

const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** View the selected computer’s schedules and recorded runs. */
export function SchedulesPage({ client, onBack, onOpenRun, canOpenRun, now = () => new Date(), timeZone = localZone() }: SchedulesPageProps) {
  const list = useSimpleData(useCallback((signal: AbortSignal) => client.list(signal), [client]));
  const runs = useSimpleData(useCallback((signal: AbortSignal) => client.runs(signal), [client]));
  const [tab, setTab] = useState<Tab>("schedules");
  const [detail, setDetail] = useState<Schedule | null>(null);
  const [detailRefresh, setDetailRefresh] = useState(0);
  const [filter, setFilter] = useState<ScheduleFilter>("all");
  const [query, setQuery] = useState("");
  const time: TimeContext = { now, timeZone };
  const refresh = () => {
    if (detail) {
      setDetailRefresh((version) => version + 1);
      return;
    }
    list.reload();
    runs.reload();
  };

  const schedules = list.kind === "ready" ? list.data.items : NO_SCHEDULES;

  const showRuns = (schedule: Schedule) => {
    setDetail(schedule);
    setQuery("");
    setTab("runs");
  };

  return (
    <div className="st-full-page sch-page">
      <SchedulePageHeader title="Schedules" onBack={onBack} count={schedules.length || undefined}
        actions={<IconButton icon={RefreshCw} label="Refresh" size="md" onClick={refresh} />}>
        <PageTabs label="Schedules views" items={TABS} value={tab} onChange={(id) => { setDetail(null); setTab(id as Tab); }} />
        <span className="sch-header-spacer" />
        <Menu label="Filters" align="end" sections={[{ id: "filters", items: SCHEDULE_FILTERS.map((f) => ({ id: f.id, label: f.label, onSelect: () => setFilter(f.id) })) }]}
          trigger={<Button tone="studio" variant="outline" size="sm" data-active={filter !== "all"}><ListFilter size={14} aria-hidden /> Filters</Button>} />
        <Input tone="studio" type="search" className="sch-search" aria-label={tab === "runs" ? "Search runs" : "Search schedules"} placeholder="Search…" value={query} maxLength={120} onChange={(e) => setQuery(e.target.value)} />
      </SchedulePageHeader>
      {tab === "schedules" ? (
        <ScheduleList client={client} list={list} schedules={schedules} query={query} filter={filter} time={time}
          onRetry={refresh} onShowRuns={showRuns} />
      ) : detail ? (
        <ScheduleRunDetail key={detail.id} load={client.runsForSchedule} schedule={detail} time={time} query={query} filter={filter} refreshVersion={detailRefresh}
          onClear={() => setDetail(null)} onOpen={onOpenRun} canOpen={canOpenRun} />
      ) : (
        <ScheduleRuns runs={runs} schedules={schedules} query={query} filter={filter} time={time}
          onRetry={refresh} onOpen={onOpenRun} canOpen={canOpenRun} />
      )}
    </div>
  );
}

function ScheduleList({ client, list, schedules, query, filter, time, onRetry, onShowRuns }: {
  client: ScheduleClient; list: SimpleLoad<{ items: Schedule[] }>; schedules: Schedule[];
  query: string; filter: ScheduleFilter; time: TimeContext;
  onRetry: () => void; onShowRuns: (schedule: Schedule) => void;
}) {
  const shown = useMemo(() => filterSchedules(schedules, query, filter), [schedules, query, filter]);
  if (list.kind === "error") return <SimpleLoadError what="Schedules" offline={list.offline} onRetry={onRetry} />;
  if (list.kind === "ready" && !schedules.length) return <p className="sch-none">No schedules on this computer yet.</p>;
  const laptop = schedules.find((schedule) => !schedule.runsOn.alwaysOn)?.runsOn;
  return <ScheduleTable client={client} schedules={shown} loading={list.kind === "loading"} time={time}
    laptop={laptop} onShowRuns={onShowRuns} />;
}

function ScheduleRuns({ runs, schedules, query, filter, time, onRetry, onOpen, canOpen }: {
  runs: SimpleLoad<{ items: ScheduleRun[] }>; schedules: Schedule[]; query: string; filter: ScheduleFilter;
  time: TimeContext; onRetry: () => void; onOpen: (run: ScheduleRun) => void; canOpen?: (run: ScheduleRun) => boolean;
}) {
  const items = runs.kind === "ready" ? runs.data.items : NO_RUNS;
  const shown = useMemo(() => filterRuns(items, schedules, query, filter), [items, schedules, query, filter]);
  if (runs.kind === "error") return <SimpleLoadError what="Runs" offline={runs.offline} onRetry={onRetry} />;
  return <>
    <table className="sch-table sch-runs" aria-label="Runs" aria-busy={runs.kind === "loading"}>
      <tbody>{shown.map((run) => <RunRow key={run.runId} run={run} time={time} onOpen={canOpen?.(run) === false ? undefined : onOpen} />)}</tbody>
    </table>
    {runs.kind === "ready" && !shown.length ? (
      <p className="sch-none">{items.length ? "No runs match." : "No runs yet. Runs show here after a schedule fires."}</p>
    ) : null}
  </>;
}

function ScheduleRunDetail({ load, schedule, time, query, filter, refreshVersion, onClear, onOpen, canOpen }: {
  load: ScheduleClient["runsForSchedule"]; schedule: Schedule; time: TimeContext; query: string; filter: ScheduleFilter;
  refreshVersion: number;
  onClear: () => void; onOpen: (run: ScheduleRun) => void; canOpen?: (run: ScheduleRun) => boolean;
}) {
  const result = useSimpleData(useCallback((signal) => load(schedule, signal), [load, schedule]), refreshVersion);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  const items = result.kind === "ready" ? filterRuns(result.data.items, [schedule], query, filter) : NO_RUNS;
  return <section aria-label={`Runs for ${schedule.name}`}>
    <Button tone="studio" variant="ghost" onClick={onClear}>All runs</Button>
    <h2 ref={heading} tabIndex={-1} className="sch-none">{schedule.name}</h2>
    {result.kind === "error" ? <SimpleLoadError what="Runs" offline={result.offline} onRetry={result.reload} /> : <>
      <table className="sch-table sch-runs" aria-label="Runs" aria-busy={result.kind === "loading"}>
        <tbody>{items.map((run) => <RunRow key={run.runId} run={run} time={time} onOpen={canOpen?.(run) === false ? undefined : onOpen} />)}</tbody>
      </table>
      {result.kind === "ready" && items.length === 0 ? <p className="sch-none">{result.data.items.length === 0 ? "No runs yet." : "No runs match."}</p> : null}
    </>}
  </section>;
}

/** Figma 3e.2 table, its no-match line and the laptop note. */
function ScheduleTable({ client, schedules, loading, time, laptop, onShowRuns }: {
  client: ScheduleClient; schedules: readonly Schedule[]; loading: boolean; time: TimeContext; laptop: ScheduleComputer | undefined;
  onShowRuns: (schedule: Schedule) => void;
}) {
  return (
    <>
      <table className="sch-table" aria-label="Schedules" aria-busy={loading}>
        <thead><tr><th><span className="sch-sr">On</span></th><th>Schedule</th><th>When</th><th>Runs on</th><th>Last run</th><th>Next</th><th><span className="sch-sr">Actions</span></th></tr></thead>
        <tbody>
          {schedules.map((s) => <ScheduleRow key={`${s.id}:${s.revision}`} client={client} initial={s} time={time} onShowRuns={onShowRuns} />)}
        </tbody>
      </table>
      {!loading && schedules.length === 0 ? <p className="sch-none">No schedules match.</p> : null}
      {laptop ? <LaptopNote computer={laptop} /> : null}
    </>
  );
}
