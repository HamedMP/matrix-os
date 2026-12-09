import { ArrowLeft, Clock, EyeOff, ListFilter, MoreHorizontal, Pause, Play, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useClient } from "@/platform/client";
import { shellContext } from "@/platform/shell-context";
import { useWorkspace } from "@/platform/workspace";
import {
  Button, ConfirmDialog, cx, Dot, EmptyState, Icon, IconButton, Input, MachineChip, Menu, MenuItem, MenuLabel, MenuSeparator, PageTabs, StatusGlyph, Switch, TemplateCard,
} from "@matrix-os/studio-ui";
import { computerBase, cronErrorMessage, deleteJob, setPaused } from "./cron-api";
import { LOCAL_ZONE, useSchedules, useSchedulesUi, type RunTone, type ScheduleRow, type SchedulesView } from "./data";
import { NewScheduleDialog } from "./NewScheduleDialog";
import { describeSchedule, nextRun, whenLabel } from "./schedule-time";
import { TasksPage } from "./TasksPage";
import { TEMPLATES } from "./templates";

const DOT: Record<RunTone, "done" | "failed" | "needs-you" | "working" | "idle"> = { done: "done", failed: "failed", "needs-you": "needs-you", working: "working", idle: "idle" };
const COLUMNS = "grid grid-cols-[28px_minmax(0,1fr)_150px_160px_190px_132px_28px] items-center gap-3 pl-4 pr-3";

/** Schedules (3e.1 empty `3045:7290`, 3e.2 list `3045:7727`, 3e.4 runs `3045:8842`) and Tasks (3e.5). */
export function SchedulesPage() {
  const view = useSchedulesUi((state) => state.view);
  useLayoutEffect(() => {
    useWorkspace.setState({ sidebarOpen: false });
  }, []);
  return (
    <>
      {view === "tasks" ? <TasksPage /> : <Schedules view={view} />}
      <NewScheduleDialog />
    </>
  );
}

function Schedules({ view }: { view: Exclude<SchedulesView, "tasks"> }) {
  const client = useClient();
  const data = useSchedules();
  const { setView, openDraft } = useSchedulesUi();
  const [query, setQuery] = useState("");
  const [state, setState] = useState<"all" | "active" | "paused">("all");
  const [computer, setComputer] = useState("all");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersRef = useRef<HTMLButtonElement>(null);
  const [refreshing, setRefreshing] = useState(false);
  const ctx = () => shellContext(client);

  const computers = useMemo(() => [...new Map(data.rows.map((row) => [row.slot, row.computer])).entries()], [data.rows]);
  const q = query.trim().toLowerCase();
  const rows = data.rows.filter((row) => (computer === "all" || row.slot === computer)
    && (state === "all" || (state === "paused") === Boolean(row.job.paused))
    && (!q || `${row.job.name} ${row.sub}`.toLowerCase().includes(q)));
  const runs = data.runs.filter((run) => !q || `${run.name} ${run.summary}`.toLowerCase().includes(q));
  const filtered = state !== "all" || computer !== "all";

  const refresh = async () => {
    setRefreshing(true);
    await data.reload();
    setRefreshing(false);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-7 shrink-0 items-center gap-2.5 px-7 pt-[21px] pb-[3px] box-content">
        <Button size="sm" variant="ghost" icon={ArrowLeft} onClick={() => ctx().setRail("studio")}>Back to app</Button>
        <h1 className="type-title m-0 text-text-primary">Schedules</h1>
        {data.rows.length ? <span className="type-body text-text-faint">{data.rows.length}</span> : null}
        <span className="min-w-0 flex-1" />
        <IconButton icon={RefreshCw} label="Refresh" disabled={refreshing} onClick={() => void refresh()} />
        <Button variant="primary" icon={Plus} onClick={() => openDraft()}>New schedule</Button>
      </header>
      <div className="flex h-[38px] shrink-0 items-end gap-2 border-b border-border-default px-7">
        <PageTabs<Exclude<SchedulesView, "tasks">> label="Schedules" value={view} onChange={setView}
          tabs={[{ value: "schedules", label: "Schedules" }, { value: "runs", label: "Runs" }]} />
        <span className="min-w-0 flex-1" />
        <span className="flex items-center gap-5 pb-[3px]">
          <Button ref={filtersRef} size="sm" variant="outline" icon={ListFilter} onClick={() => setFiltersOpen(true)} className={cx(filtered && "border-ring")}>Filters</Button>
          <Input aria-label="Search schedules" placeholder="Search…" value={query} onChange={(event) => setQuery(event.target.value)} className="w-[220px]" />
        </span>
        <Menu anchor={filtersRef} open={filtersOpen} onClose={() => setFiltersOpen(false)} label="Filters" align="end" width={220}>
          <MenuLabel>State</MenuLabel>
          {(["all", "active", "paused"] as const).map((value) => (
            <MenuItem key={value} role="menuitemradio" checked={state === value} onSelect={() => setState(value)}>{value === "all" ? "All" : value === "active" ? "Active" : "Paused"}</MenuItem>
          ))}
          <MenuSeparator />
          <MenuLabel>Runs on</MenuLabel>
          <MenuItem role="menuitemradio" checked={computer === "all"} onSelect={() => setComputer("all")}>All computers</MenuItem>
          {computers.map(([slot, label]) => <MenuItem key={slot} role="menuitemradio" checked={computer === slot} onSelect={() => setComputer(slot)}>{label}</MenuItem>)}
        </Menu>
      </div>
      {data.unreachable.length ? (
        <p className="type-small m-0 px-7 pt-3 text-tint-text-needs-you">{data.unreachable.join(", ")} didn't answer; their schedules aren't shown.</p>
      ) : null}
      {view === "schedules" ? (
        data.rows.length === 0 ? (data.status === "loading" ? <div className="flex-1" /> : data.status === "error" ? (
          <div className="flex flex-1 items-center justify-center pb-16">
            <EmptyState icon={Clock} title="Schedules didn't load" description="Your computers didn't answer." actions={<Button variant="outline" onClick={() => void refresh()}>Try again</Button>} />
          </div>
        ) : <Templates />) : (
          <ScheduleTable rows={rows} onChanged={() => void data.reload()} />
        )
      ) : (
        <RunsTable runs={runs} loading={data.status === "loading"} />
      )}
    </div>
  );
}

function Templates() {
  const openDraft = useSchedulesUi((state) => state.openDraft);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-[560px] flex-col pt-[46px] pb-10">
        <h2 className="type-body-medium m-0 text-center text-text-primary">No schedules yet</h2>
        <p className="type-small m-0 mt-3 text-center text-text-muted">Run prompts on a schedule, even offline.</p>
        <h3 className="type-body-medium m-0 mt-12 mb-2 text-text-primary">Start from a template</h3>
        <div className="flex flex-col gap-2.5">
          {TEMPLATES.map((template) => (
            <TemplateCard key={template.name} category={template.category} title={template.name} description={template.summary}
              onSelect={() => openDraft({ name: template.name, message: template.prompt, schedule: { type: "cron", cron: template.cron, timezone: LOCAL_ZONE } })} />
          ))}
          <button type="button" onClick={() => openDraft()} className="type-body-medium flex h-10 items-center gap-2 rounded-lg border border-border-default bg-surface-base px-4 text-left text-text-primary hover:bg-surface-hover">
            <Icon icon={Plus} size={14} />Start from scratch
          </button>
        </div>
      </div>
    </div>
  );
}

function ScheduleTable({ rows, onChanged }: { rows: readonly ScheduleRow[]; onChanged(): void }) {
  const client = useClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [menu, setMenu] = useState<ScheduleRow | null>(null);
  const [confirm, setConfirm] = useState<ScheduleRow | null>(null);
  const menuAnchor = useRef<HTMLElement | null>(null);
  const now = new Date();
  const ctx = () => shellContext(client);
  const laptop = rows.some((row) => !row.alwaysOn);

  const toggle = async (row: ScheduleRow, enabled: boolean) => {
    setBusy(row.key);
    try {
      await setPaused(await computerBase(client, row.slot), row.job.id, !enabled);
      onChanged();
    } catch (error: unknown) {
      ctx().notify({ tone: "error", title: enabled ? "Couldn't resume" : "Couldn't pause", body: cronErrorMessage(error, "pause") });
    } finally {
      setBusy(null);
    }
  };
  const remove = async (row: ScheduleRow) => {
    setConfirm(null);
    setBusy(row.key);
    try {
      await deleteJob(await computerBase(client, row.slot), row.job.id);
      ctx().notify({ tone: "success", title: `Deleted ${row.job.name}` });
      onChanged();
    } catch (error: unknown) {
      ctx().notify({ tone: "error", title: "Couldn't delete", body: cronErrorMessage(error, "delete") });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-10">
      <div role="table" aria-label="Schedules">
        <div role="row" className={cx(COLUMNS, "type-caption h-10 border-b border-border-default pt-2 text-text-faint")}>
          <span /><span role="columnheader">Schedule</span><span role="columnheader">When</span><span role="columnheader">Runs on</span>
          <span role="columnheader">Last run</span><span role="columnheader">Next</span><span />
        </div>
        {rows.map((row) => {
          const paused = Boolean(row.job.paused);
          const next = paused ? null : nextRun(row.job.schedule, row.zone, now, row.job.lastRunAt, row.job.createdAt);
          return (
            <div key={row.key} role="row" className={cx(COLUMNS, "group h-[52px] border-b border-border-default hover:bg-surface-hover", menu?.key === row.key && "bg-surface-hover")}>
              <span role="cell"><Switch checked={!paused} disabled={busy === row.key} label={`${row.job.name} ${paused ? "paused" : "on"}`} onChange={(on) => void toggle(row, on)} /></span>
              <span role="cell" className={cx("flex min-w-0 flex-col", paused && "opacity-50")}>
                <span className="type-body-medium truncate text-text-primary">{row.job.name}</span>
                <span className="type-small truncate text-text-muted">{row.sub}</span>
              </span>
              <span role="cell" className={cx("type-small flex items-center gap-1.5 text-text-primary", paused && "opacity-50")} title={row.zone}>
                <Icon icon={Clock} size={14} className="shrink-0 text-text-muted" />{describeSchedule(row.job.schedule, row.zone)}
              </span>
              <span role="cell" className={cx(paused && "opacity-50")}><MachineChip name={row.computer} state={row.online ? "connected" : "offline"} /></span>
              <span role="cell" className="type-small flex min-w-0 items-center gap-2">
                <Dot tone={row.last ? DOT[row.last.tone] : "idle"} />
                <span className={cx("truncate", row.last?.tone === "failed" ? "text-tint-text-failed" : paused || !row.last ? "text-text-muted" : "text-text-primary")}>{row.last?.text ?? "Not yet"}</span>
              </span>
              <span role="cell" className={cx("type-small truncate", paused ? "text-text-muted" : "text-text-primary")}>{paused ? "Paused" : next ? whenLabel(next, now, row.zone) : "—"}</span>
              <span role="cell">
                <IconButton icon={MoreHorizontal} label={`${row.job.name} actions`} onClick={(event) => { menuAnchor.current = event.currentTarget; setMenu(row); }} />
              </span>
            </div>
          );
        })}
      </div>
      {laptop ? (
        <p className="type-caption m-0 flex items-center gap-1.5 pt-3 pl-4 text-text-faint"><Icon icon={EyeOff} size={12} />This Mac runs while awake. Move to an always-on computer for 24/7.</p>
      ) : null}
      {rows.length === 0 ? <p className="type-small m-0 px-4 pt-6 text-text-muted">Nothing matches.</p> : null}
      <Menu anchor={menuAnchor} open={menu !== null} onClose={() => setMenu(null)} label="Schedule actions" align="end" width={200}>
        {menu ? (
          <>
            <MenuItem icon={menu.job.paused ? Play : Pause} onSelect={() => { const row = menu; setMenu(null); void toggle(row, Boolean(row.job.paused)); }}>{menu.job.paused ? "Resume" : "Pause"}</MenuItem>
            <MenuSeparator />
            <MenuItem icon={Trash2} destructive onSelect={() => { setConfirm(menu); setMenu(null); }}>Delete…</MenuItem>
          </>
        ) : null}
      </Menu>
      <ConfirmDialog open={confirm !== null} title={`Delete ${confirm?.job.name ?? "schedule"}?`} description="It stops running on every computer. Past runs stay in chat."
        confirmLabel="Delete" onConfirm={() => confirm && void remove(confirm)} onCancel={() => setConfirm(null)} />
    </div>
  );
}

function RunsTable({ runs, loading }: { runs: ReturnType<typeof useSchedules>["runs"]; loading: boolean }) {
  const client = useClient();
  const now = new Date();
  if (!runs.length) {
    return loading ? <div className="flex-1" /> : (
      <div className="flex flex-1 items-center justify-center pb-16">
        <EmptyState icon={Clock} title="No runs yet" description="Runs show here after a schedule fires." />
      </div>
    );
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 pt-3 pb-10">
      <div role="table" aria-label="Runs">
        {runs.map((run) => (
          <div key={run.key} role="row" className={cx("grid h-11 grid-cols-[16px_200px_110px_90px_160px_minmax(0,1fr)_auto] items-center gap-3 border-b border-border-default pr-6 pl-4",
            run.status === "failed" ? "bg-surface-hover" : "")}>
            <span role="cell">{run.status === "working" ? <StatusGlyph status="working" size={12} /> : <Dot tone={DOT[run.status]} />}</span>
            <span role="cell" className="type-body-medium truncate text-text-primary">{run.name}</span>
            <span role="cell" className="type-small text-text-muted">{whenLabel(run.at, now, LOCAL_ZONE)}</span>
            <span role="cell" className="type-small text-text-muted">{run.duration}</span>
            <span role="cell"><MachineChip name={run.computer} /></span>
            <span role="cell" className={cx("type-small truncate", run.status === "failed" ? "text-tint-text-failed" : "text-text-primary")}>{run.summary}</span>
            <span role="cell">{run.open ? <Button size="sm" variant="ghost" onClick={() => shellContext(client).setRail("studio")}>{run.open}</Button> : null}</span>
          </div>
        ))}
      </div>
      <p className="type-caption m-0 pt-3 pl-4 text-text-faint">Each schedule keeps its latest run here.</p>
    </div>
  );
}
