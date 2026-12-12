import { Clock, Ellipsis, WifiOff } from "lucide-react";
import type { Schedule, ScheduleClient, ScheduleComputer, ScheduleRun, ScheduleRunStatus } from "@matrix-os/contracts/schedules";
import { Button } from "../Button.js";
import { IconButton } from "../studio/primitives/IconButton.js";
import { MachineChip } from "../studio/primitives/MachineChip.js";
import { Status } from "../studio/primitives/Status.js";
import { Switch } from "../studio/primitives/Switch.js";
import { Menu } from "../studio/shell/Menu.js";
import type { StudioStatusKind } from "../studio/icon-map.js";
import { describeTrigger } from "./describe-trigger.js";
import { durationLabel, whenLabel } from "./schedule-time.js";
import { useScheduleToggle } from "./use-schedule-toggle.js";

const RUN_STATUS: Record<ScheduleRunStatus, { status: StudioStatusKind; label: string }> = {
  running: { status: "working", label: "Running" },
  succeeded: { status: "done", label: "Succeeded" },
  failed: { status: "failed", label: "Failed" },
  waiting: { status: "needs-you", label: "Waiting for you" },
  skipped: { status: "idle", label: "Skipped" },
};

export interface TimeContext { now: () => Date; timeZone: string }

function Computer({ computer }: { computer: ScheduleComputer }) {
  return <MachineChip name={computer.label} kind={computer.kind} connection={computer.online ? "connected" : "offline"} />;
}

/** "matrix-os · claude", "Matrix · Sonnet 5", "Rabbit · Inbox triage". */
function targetLine(schedule: Schedule): string {
  const where = schedule.target.project ?? (schedule.target.kind === "rabbit" ? "Rabbit" : schedule.runsOn.label);
  return `${where} · ${schedule.target.label}`;
}

/** "Today 09:00 · 3m", "Today 02:00 · exit 1", "Today 08:30 · waiting", "Last Fri · 5m". */
function lastRunText(run: NonNullable<Schedule["lastRun"]>, time: TimeContext): string {
  const when = whenLabel(run.startedAt, time.now(), time.timeZone);
  switch (run.status) {
    case "failed": return `${when} · ${run.exitCode !== null ? `exit ${run.exitCode}` : "failed"}`;
    case "waiting": return `${when} · waiting`;
    case "running": return `${when} · running`;
    case "skipped": return `${when} · skipped`;
    case "succeeded": return run.durationMs !== null ? `${when} · ${durationLabel(run.durationMs)}` : when;
  }
}

/** Figma 3e.2 row: switch, name and target, when, computer, last run, next, ⋯. */
export function ScheduleRow({ client, initial, time, onRunNow, onShowRuns }: {
  client: ScheduleClient; initial: Schedule; time: TimeContext; onRunNow: ((schedule: Schedule) => void) | null; onShowRuns: (schedule: Schedule) => void;
}) {
  const { confirmed: s, enabled, conflict, failed, toggle, keepMine, takeTheirs } = useScheduleToggle(client, initial);
  const last = s.lastRun;
  return (
    <tr className="sch-row" aria-label={s.name} data-enabled={enabled}>
      <td className="sch-col-switch"><Switch checked={enabled} label={s.name} onCheckedChange={toggle} disabled={s.pausable === false} /></td>
      <td className="sch-col-name">
        <strong>{s.name}</strong>
        <span>{targetLine(s)}</span>
        {conflict ? (
          <span className="sch-inline-alert">
            <span role="alert">Someone else changed this.</span>
            <Button tone="studio" size="sm" variant="outline" onClick={takeTheirs}>Their change</Button>
            <Button tone="studio" size="sm" onClick={keepMine}>Keep mine</Button>
          </span>
        ) : failed ? <span className="sch-inline-alert" role="alert">Couldn’t save. Try again.</span> : null}
      </td>
      <td className="sch-col-when"><Clock aria-hidden strokeWidth={1.75} />{describeTrigger(s.trigger, "compact", time.timeZone)}</td>
      <td className="sch-col-computer"><Computer computer={s.runsOn} /></td>
      <td className="sch-col-last">
        {last ? (
          <><Status status={RUN_STATUS[last.status].status} label={RUN_STATUS[last.status].label} /><span data-tone={last.status === "failed" ? "failed" : undefined}>{lastRunText(last, time)}</span></>
        ) : <span className="sch-muted">Never run</span>}
      </td>
      <td className="sch-col-next">{enabled ? (s.nextAt ? whenLabel(s.nextAt, time.now(), time.timeZone) : "—") : "Paused"}</td>
      <td className="sch-col-menu">
        <Menu label={`${s.name} actions`} align="end"
          sections={[{ id: "run", items: [
            ...(onRunNow ? [{ id: "run-now", label: "Run now", onSelect: () => onRunNow(s) }] : []),
            { id: "show-runs", label: "Show runs", onSelect: () => onShowRuns(s) },
          ] }]}
          trigger={<IconButton icon={Ellipsis} label={`More actions for ${s.name}`} />} />
      </td>
    </tr>
  );
}

/** "running 2m" while it runs, otherwise the duration. */
function runDuration(run: ScheduleRun, time: TimeContext): string {
  if (run.status === "running" || run.durationMs === null) {
    const elapsed = Math.max(0, time.now().getTime() - new Date(run.startedAt).getTime());
    return `running ${durationLabel(Math.floor(elapsed / 60_000) * 60_000)}`;
  }
  return durationLabel(run.durationMs);
}

/** Figma 3e.4 row: status, schedule, started, duration, computer, summary, Open / Open logs. */
export function RunRow({ run, time, onOpen }: { run: ScheduleRun; time: TimeContext; onOpen?: (run: ScheduleRun) => void }) {
  const when = whenLabel(run.startedAt, time.now(), time.timeZone);
  return (
    <tr className="sch-run" aria-label={`${run.scheduleName} ${when}`}>
      <td className="sch-run-status"><Status status={RUN_STATUS[run.status].status} label={RUN_STATUS[run.status].label} /></td>
      <td className="sch-run-name"><strong>{run.scheduleName}</strong></td>
      <td className="sch-run-when">{when}</td>
      <td className="sch-run-duration">{runDuration(run, time)}</td>
      <td className="sch-run-computer"><Computer computer={run.computer} /></td>
      <td className="sch-run-summary" data-tone={run.status === "failed" ? "failed" : undefined}>{run.summary}</td>
      <td className="sch-run-open">
        {onOpen ? <Button tone="studio" variant="ghost" size="sm" onClick={() => onOpen(run)}>{run.open === "logs" ? "Open logs" : "Open"}</Button> : null}
      </td>
    </tr>
  );
}

/** 3e.2 footnote: a laptop runs schedules only while it is awake. */
export function LaptopNote({ computer }: { computer: ScheduleComputer }) {
  return <p className="sch-note"><WifiOff aria-hidden strokeWidth={1.75} />{computer.label} runs while awake. Move to cloud for 24/7.</p>;
}
