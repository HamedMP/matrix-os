import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ListFilter, Plus, RefreshCw } from "lucide-react";
import type { Schedule, ScheduleClient, ScheduleComputer, ScheduleRun } from "@matrix-os/contracts/schedules";
import { Button } from "../Button.js";
import { Input } from "../Input.js";
import { IconButton } from "../studio/primitives/IconButton.js";
import { PageTabs } from "../studio/primitives/PageTab.js";
import { Menu } from "../studio/shell/Menu.js";
import { SchedulePageHeader } from "./SchedulePageHeader.js";
import { SimpleLoadError } from "../simple-mode/SimpleLoadStates.js";
import { useSimpleData } from "../simple-mode/use-simple-data.js";
import { NewScheduleDialog, type ScheduleDraftSeed } from "./NewScheduleDialog.js";
import { filterRuns, filterSchedules, SCHEDULE_FILTERS, type ScheduleFilter } from "./schedule-filters.js";
import { LaptopNote, RunRow, ScheduleRow, type TimeContext } from "./ScheduleRows.js";
import { ScheduleTemplates } from "./ScheduleTemplates.js";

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
  canCreate?: boolean;
  now?: () => Date;
  timeZone?: string;
  /** A New… › New schedule request (a growing number; 0 for none): the page opens the New schedule dialog once per number. */
  newRequest?: number;
}

const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * Studio Schedules, opened from the rail: Figma 3e.1 (empty with templates), 3e.2 (list), 3e.3 (New
 * schedule) and 3e.4 (runs). Reads the shared schedule model, the same one as Simple Automations.
 */
export function SchedulesPage({ client, onBack, onOpenRun, canOpenRun, canCreate = true, newRequest = 0, now = () => new Date(), timeZone = localZone() }: SchedulesPageProps) {
  const list = useSimpleData(useCallback((signal: AbortSignal) => client.list(signal), [client]));
  const runs = useSimpleData(useCallback((signal: AbortSignal) => client.runs(signal), [client]));
  const templates = useSimpleData(useCallback((signal: AbortSignal) => client.templates(signal), [client]));
  const options = useSimpleData(useCallback((signal: AbortSignal) => client.options(signal), [client]));
  const [tab, setTab] = useState<Tab>("schedules");
  const [detail, setDetail] = useState<Schedule | null>(null);
  const [detailRefresh, setDetailRefresh] = useState(0);
  const [filter, setFilter] = useState<ScheduleFilter>("all");
  const [query, setQuery] = useState("");
  const [editor, setEditor] = useState<{ seed: ScheduleDraftSeed | null } | null>(null);
  const [seenRequest, setSeenRequest] = useState(0);
  if (newRequest && newRequest !== seenRequest) {
    setSeenRequest(newRequest);
    setEditor({ seed: null });
  }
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
  const runItems = runs.kind === "ready" ? runs.data.items : NO_RUNS;
  const shownSchedules = useMemo(() => filterSchedules(schedules, query, filter), [schedules, query, filter]);
  const shownRuns = useMemo(() => filterRuns(runItems, schedules, query, filter), [runItems, schedules, query, filter]);
  const laptop = schedules.find((s) => !s.runsOn.alwaysOn)?.runsOn;
  const canEdit = canCreate && options.kind === "ready";

  const runNow = async (schedule: Schedule) => {
    if (!client.runNow) return;
    try {
      await client.runNow(schedule.id);
      refresh();
    } catch (failure: unknown) {
      console.warn("[schedules] run now failed", failure instanceof Error ? failure.name : "UnknownError");
    }
  };

  if (list.kind === "error") return <SimpleLoadError what="Schedules" offline={list.offline} onRetry={refresh} />;
  const empty = list.kind === "ready" && schedules.length === 0;
  const schedulesView = empty
    ? canCreate
      ? <ScheduleTemplates templates={templates.kind === "ready" ? templates.data.items : []} disabled={!canEdit} onPick={(seed) => setEditor({ seed })} />
      : <p className="sch-none">No schedules on this computer yet.</p>
    : <ScheduleTable client={client} schedules={shownSchedules} loading={list.kind === "loading"} time={time} laptop={laptop}
        onRunNow={client.runNow ? (schedule) => { void runNow(schedule); } : null} onShowRuns={(schedule) => {
          setDetail(client.runsForSchedule ? schedule : null);
          setQuery(client.runsForSchedule ? "" : schedule.name);
          setTab("runs");
        }} />;
  const runsView = runs.kind === "error" ? <SimpleLoadError what="Runs" offline={runs.offline} onRetry={refresh} /> : (
    <table className="sch-table sch-runs" aria-label="Runs" aria-busy={runs.kind === "loading"}>
      <tbody>{shownRuns.map((r) => <RunRow key={r.runId} run={r} time={time} onOpen={canOpenRun?.(r) === false ? undefined : onOpenRun} />)}</tbody>
    </table>
  );
  const runsEmpty = runs.kind === "ready" && shownRuns.length === 0
    ? <p className="sch-none">{runItems.length === 0 ? "No runs yet. Runs show here after a schedule fires." : "No runs match."}</p> : null;

  return (
    <div className="st-full-page sch-page">
      <SchedulePageHeader title="Schedules" onBack={onBack} count={list.kind === "ready" && !empty ? schedules.length : undefined}
        actions={<>
          <IconButton icon={RefreshCw} label="Refresh" size="md" onClick={refresh} />
          {canCreate ? <Button tone="studio" disabled={!canEdit} onClick={() => setEditor({ seed: null })}><Plus size={14} aria-hidden /> New schedule</Button> : null}
        </>}>
        <PageTabs label="Schedules views" items={TABS} value={tab} onChange={(id) => { setDetail(null); setTab(id as Tab); }} />
        <span className="sch-header-spacer" />
        <Menu label="Filters" align="end" sections={[{ id: "filters", items: SCHEDULE_FILTERS.map((f) => ({ id: f.id, label: f.label, onSelect: () => setFilter(f.id) })) }]}
          trigger={<Button tone="studio" variant="outline" size="sm" data-active={filter !== "all"}><ListFilter size={14} aria-hidden /> Filters</Button>} />
        <Input tone="studio" type="search" className="sch-search" aria-label={tab === "runs" ? "Search runs" : "Search schedules"} placeholder="Search…" value={query} maxLength={120} onChange={(e) => setQuery(e.target.value)} />
      </SchedulePageHeader>
      {tab === "schedules" ? schedulesView : detail && client.runsForSchedule ? (
        <ScheduleRunDetail key={detail.id} load={client.runsForSchedule} schedule={detail} time={time} query={query} filter={filter} refreshVersion={detailRefresh}
          onClear={() => setDetail(null)} onOpen={onOpenRun} canOpen={canOpenRun} />
      ) : <>{runsView}{runsEmpty}</>}
      {canCreate && editor && options.kind === "ready" ? (
        <NewScheduleDialog client={client} options={options.data} seed={editor.seed} now={now} timeZone={timeZone}
          onClose={() => setEditor(null)} onCreated={() => { setEditor(null); refresh(); }} />
      ) : null}
    </div>
  );
}

function ScheduleRunDetail({ load, schedule, time, query, filter, refreshVersion, onClear, onOpen, canOpen }: {
  load: NonNullable<ScheduleClient["runsForSchedule"]>; schedule: Schedule; time: TimeContext; query: string; filter: ScheduleFilter;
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
function ScheduleTable({ client, schedules, loading, time, laptop, onRunNow, onShowRuns }: {
  client: ScheduleClient; schedules: readonly Schedule[]; loading: boolean; time: TimeContext; laptop: ScheduleComputer | undefined;
  onRunNow: ((schedule: Schedule) => void) | null; onShowRuns: (schedule: Schedule) => void;
}) {
  return (
    <>
      <table className="sch-table" aria-label="Schedules" aria-busy={loading}>
        <thead><tr><th><span className="sch-sr">On</span></th><th>Schedule</th><th>When</th><th>Runs on</th><th>Last run</th><th>Next</th><th><span className="sch-sr">Actions</span></th></tr></thead>
        <tbody>
          {schedules.map((s) => <ScheduleRow key={`${s.id}:${s.revision}`} client={client} initial={s} time={time} onRunNow={onRunNow} onShowRuns={onShowRuns} />)}
        </tbody>
      </table>
      {!loading && schedules.length === 0 ? <p className="sch-none">No schedules match.</p> : null}
      {laptop ? <LaptopNote computer={laptop} /> : null}
    </>
  );
}
