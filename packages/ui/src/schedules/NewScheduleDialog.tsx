import { useId, useState, type Dispatch, type SetStateAction } from "react";
import * as TabsPrimitive from "@radix-ui/react-tabs";
import { CalendarClock, Play, X } from "lucide-react";
import {
  CreateScheduleSchema, type CreateSchedule, type Schedule, type ScheduleClient, type ScheduleOptions, type ScheduleTrigger,
} from "@matrix-os/contracts/schedules";
import { Button } from "../Button.js";
import { Dialog } from "../Dialog.js";
import { Input } from "../Input.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import { IconButton } from "../studio/primitives/IconButton.js";
import { Switch } from "../studio/primitives/Switch.js";
import { describeTrigger } from "./describe-trigger.js";
import { cronForDays, nextRunsPreview } from "./schedule-time.js";

type Repeat = "once" | "hourly" | "daily" | "weekly" | "cron";
const REPEATS: { id: Repeat; label: string }[] = [
  { id: "once", label: "Once" }, { id: "hourly", label: "Hourly" }, { id: "daily", label: "Daily" }, { id: "weekly", label: "Weekly" }, { id: "cron", label: "Cron" },
];
/** Monday first, as in Figma 3e.3; values are cron weekdays (0 = Sunday). */
const DAYS = [
  { value: 1, short: "M", name: "Monday" }, { value: 2, short: "T", name: "Tuesday" }, { value: 3, short: "W", name: "Wednesday" },
  { value: 4, short: "T", name: "Thursday" }, { value: 5, short: "F", name: "Friday" }, { value: 6, short: "S", name: "Saturday" }, { value: 0, short: "S", name: "Sunday" },
];
const WEEKDAYS = [1, 2, 3, 4, 5];

export interface ScheduleDraftSeed { name: string; prompt: string; trigger: ScheduleTrigger }

/** `clock` is the last valid "HH:MM"; `clockText` is what the person typed (it may be mid-edit or invalid). */
interface Draft { repeat: Repeat; days: number[]; clock: string; clockText: string; onceAt: string; cron: string }

const CLOCK = /^([01]?\d|2[0-3]):([0-5]\d)$/;
/** "7:05" → "07:05"; null when it isn't a 24-hour time. */
function normalizeClock(text: string): string | null {
  const match = CLOCK.exec(text.trim());
  return match ? `${match[1]!.padStart(2, "0")}:${match[2]}` : null;
}

/** Turns a template's trigger into the dialog's fields. */
function draftFrom(trigger: ScheduleTrigger | undefined): Draft {
  const fallback: Draft = { repeat: "weekly", days: WEEKDAYS, clock: "09:00", clockText: "09:00", onceAt: "", cron: "0 9 * * 1-5" };
  if (!trigger) return fallback;
  if (trigger.kind === "interval") return { ...fallback, repeat: "hourly" };
  if (trigger.kind === "once") return { ...fallback, repeat: "once", onceAt: trigger.at.slice(0, 16) };
  if (trigger.kind !== "cron") return fallback;
  const [minute, hour, dom, month, weekday] = trigger.expr.split(/\s+/);
  if (dom !== "*" || month !== "*" || !/^\d+$/.test(minute!) || !/^\d+$/.test(hour!)) return { ...fallback, repeat: "cron", cron: trigger.expr };
  const clock = `${hour!.padStart(2, "0")}:${minute!.padStart(2, "0")}`;
  if (weekday === "*") return { ...fallback, repeat: "daily", days: [0, 1, 2, 3, 4, 5, 6], clock, clockText: clock };
  const days = weekday === "1-5" ? WEEKDAYS : weekday!.split(",").map(Number).filter((d) => d >= 0 && d <= 6);
  return days.length ? { ...fallback, repeat: "weekly", days, clock, clockText: clock } : { ...fallback, repeat: "cron", cron: trigger.expr };
}

function triggerFor(draft: Draft, timeZone: string): ScheduleTrigger | null {
  if ((draft.repeat === "daily" || draft.repeat === "weekly") && !normalizeClock(draft.clockText)) return null;
  switch (draft.repeat) {
    case "hourly": return { kind: "interval", everyMs: 3_600_000 };
    case "daily": return { kind: "cron", expr: cronForDays([0, 1, 2, 3, 4, 5, 6], draft.clock), tz: timeZone };
    case "weekly": return draft.days.length ? { kind: "cron", expr: cronForDays(draft.days, draft.clock), tz: timeZone } : null;
    case "cron": return { kind: "cron", expr: draft.cron.trim(), tz: timeZone };
    case "once": {
      const at = new Date(draft.onceAt);
      return Number.isNaN(at.getTime()) ? null : { kind: "once", at: at.toISOString() };
    }
  }
}

function supportedZones(current: string): string[] {
  const all = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  return [...new Set([current, "UTC", ...all])];
}

export interface NewScheduleDialogProps {
  client: ScheduleClient;
  options: ScheduleOptions;
  /** A template (3e.1) prefills the draft; null starts from scratch. */
  seed: ScheduleDraftSeed | null;
  now: () => Date;
  timeZone: string;
  onClose: () => void;
  onCreated: (schedule: Schedule) => void;
}

/** Figma 3e.3 New schedule: name, prompt, where and with what it runs, when it repeats, and a preview. */
export function NewScheduleDialog({ client, options, seed, now, timeZone, onClose, onCreated }: NewScheduleDialogProps) {
  const ids = useId();
  const [name, setName] = useState(seed?.name ?? "");
  const [prompt, setPrompt] = useState(seed?.prompt ?? "");
  const [project, setProject] = useState(options.projects[0] ?? "");
  const [computerId, setComputerId] = useState(options.computers[0]?.computerId ?? "");
  const [agent, setAgent] = useState(options.agents[0]?.id ?? "");
  const [draft, setDraft] = useState<Draft>(() => draftFrom(seed?.trigger));
  const [zone, setZone] = useState(seed?.trigger.kind === "cron" ? seed.trigger.tz : timeZone);
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  const computer = options.computers.find((c) => c.computerId === computerId);
  const trigger = triggerFor(draft, zone);
  const body: CreateSchedule | null = trigger ? (() => {
    const parsed = CreateScheduleSchema.safeParse({ name, prompt, trigger, project: project || null, computerId, agent, notify });
    return parsed.success ? parsed.data : null;
  })() : null;
  const runsNote = computer ? (computer.alwaysOn ? "runs offline" : `runs while ${computer.label} is awake`) : "";

  const runOnce = async () => {
    if (!body || !client.runOnce) return;
    setBusy(true);
    setMessage(null);
    try {
      const run = await client.runOnce(body);
      setMessage({ tone: "ok", text: `Started on ${run.computer.label}.` });
    } catch (failure: unknown) {
      console.warn("[schedules] run once failed", failure instanceof Error ? failure.name : "UnknownError");
      setMessage({ tone: "error", text: "Couldn’t start it. Try again." });
    } finally {
      setBusy(false);
    }
  };
  const create = async () => {
    if (!body) return;
    setBusy(true);
    setMessage(null);
    try {
      onCreated(await client.create(body));
    } catch (failure: unknown) {
      console.warn("[schedules] create failed", failure instanceof Error ? failure.name : "UnknownError");
      setMessage({ tone: "error", text: "Couldn’t create the schedule. Try again." });
      setBusy(false);
    }
  };

  return (
    <Dialog open onClose={onClose} tone="studio" className="sch-editor" aria-label="New schedule">
      <div className="sch-editor-head">
        <h2>New schedule</h2>
        <IconButton icon={X} label="Close" onClick={onClose} />
      </div>
      <div className="sch-editor-body">
        <Input tone="studio" id={`${ids}-name`} label="Name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
        <div className="sch-field">
          <label className="st-field-label" htmlFor={`${ids}-prompt`}>What to do</label>
          <textarea id={`${ids}-prompt`} className="st-input sch-prompt" value={prompt} maxLength={4096} rows={4} onChange={(e) => setPrompt(e.target.value)} />
        </div>
        <div className="sch-row3">
          {options.projects.length ? <SelectField label="Project" value={project} onChange={setProject} items={options.projects.map((p) => ({ value: p, label: p }))} /> : null}
          <SelectField label="Runs on" value={computerId} onChange={setComputerId} items={options.computers.map((c) => ({ value: c.computerId, label: c.label }))} />
          <SelectField label="Agent" value={agent} onChange={setAgent} items={options.agents.map((a) => ({ value: a.id, label: a.detail ? `${a.label} ${a.detail}` : a.label }))} />
        </div>
        <RepeatFields draft={draft} setDraft={setDraft} zone={zone} setZone={setZone} trigger={trigger} now={now} runsNote={runsNote} />
        <div className="sch-notify">
          <span>Notify me when it needs me or fails</span>
          <Switch checked={notify} label="Notify me when it needs me or fails" onCheckedChange={setNotify} />
        </div>
        {message ? <p className="sch-message" role={message.tone === "error" ? "alert" : "status"} data-tone={message.tone}>{message.text}</p> : null}
      </div>
      <div className="sch-editor-foot">
        {client.runOnce ? <Button tone="studio" variant="ghost" disabled={!body || busy} onClick={() => { void runOnce(); }}><Play size={14} aria-hidden /> Run once now</Button> : null}
        <span className="sch-header-spacer" />
        <Button tone="studio" variant="ghost" onClick={onClose}>Cancel</Button>
        <Button tone="studio" disabled={!body || busy} onClick={() => { void create(); }}>Create schedule</Button>
      </div>
    </Dialog>
  );
}

function SelectField({ label, value, onChange, items }: { label: string; value: string; onChange: (value: string) => void; items: { value: string; label: string }[] }) {
  const id = useId();
  return (
    <div className="sch-field">
      <span className="st-field-label" id={id}>{label}</span>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger tone="studio" aria-labelledby={id}><SelectValue /></SelectTrigger>
        <SelectContent>
          {items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}

/** Repeat, its day/time/cron fields, the time zone and the next-runs preview (3e.3). */
function RepeatFields({ draft, setDraft, zone, setZone, trigger, now, runsNote }: {
  draft: Draft; setDraft: Dispatch<SetStateAction<Draft>>; zone: string; setZone: (zone: string) => void;
  trigger: ScheduleTrigger | null; now: () => Date; runsNote: string;
}) {
  const id = useId();
  const preview = previewFor(draft, trigger, now(), zone);
  const patch = (change: Partial<Draft>) => setDraft((d) => ({ ...d, ...change }));
  const clocked = draft.repeat === "weekly" || draft.repeat === "daily";
  return (
    <>
      <div className="sch-field">
        <span className="st-field-label" id={`${id}-repeat`}>Repeat</span>
        <TabsPrimitive.Root value={draft.repeat} onValueChange={(value) => patch({ repeat: value as Repeat })} activationMode="manual">
          <TabsPrimitive.List aria-labelledby={`${id}-repeat`} className="sch-segmented">
            {REPEATS.map((r) => <TabsPrimitive.Trigger key={r.id} value={r.id}>{r.label}</TabsPrimitive.Trigger>)}
          </TabsPrimitive.List>
        </TabsPrimitive.Root>
      </div>
      <div className="sch-row3">
        {draft.repeat === "weekly" ? <DayPicker days={draft.days} onChange={(days) => patch({ days })} /> : null}
        {clocked ? (
          <Input tone="studio" id={`${id}-at`} label="At" type="text" inputMode="numeric" maxLength={5} placeholder="09:00" className="sch-at"
            value={draft.clockText} error={normalizeClock(draft.clockText) ? undefined : "Use 24-hour time, like 09:00."}
            onChange={(e) => { const next = normalizeClock(e.target.value); patch(next ? { clockText: e.target.value, clock: next } : { clockText: e.target.value }); }} />
        ) : null}
        {draft.repeat === "once" ? <Input tone="studio" id={`${id}-once`} label="At" type="datetime-local" value={draft.onceAt} onChange={(e) => patch({ onceAt: e.target.value })} /> : null}
        {draft.repeat === "cron" ? <Input tone="studio" id={`${id}-cron`} label="Cron" value={draft.cron} maxLength={128} spellCheck={false} onChange={(e) => patch({ cron: e.target.value })} /> : null}
        {clocked || draft.repeat === "cron" ? <SelectField label="Time zone" value={zone} onChange={setZone} items={supportedZones(zone).map((z) => ({ value: z, label: z }))} /> : null}
      </div>
      {preview ? <p className="sch-next"><CalendarClock aria-hidden strokeWidth={1.75} />Next: {preview}{runsNote ? ` · ${runsNote}` : ""}</p> : null}
    </>
  );
}

function DayPicker({ days, onChange }: { days: readonly number[]; onChange: (days: number[]) => void }) {
  const selected = new Set(days);
  return (
    <div className="sch-field">
      <span className="st-field-label">On</span>
      <div className="sch-days">
        {DAYS.map((d) => (
          <button key={d.name} type="button" className="sch-day" aria-label={d.name} aria-pressed={selected.has(d.value)}
            onClick={() => onChange(selected.has(d.value) ? days.filter((x) => x !== d.value) : [...days, d.value])}>{d.short}</button>
        ))}
      </div>
    </div>
  );
}

/** "Thu, Fri, Mon 09:00" for day-and-time repeats; the compact trigger words otherwise. */
function previewFor(draft: Draft, trigger: ScheduleTrigger | null, now: Date, zone: string): string {
  if (draft.repeat === "daily") return nextRunsPreview([0, 1, 2, 3, 4, 5, 6], draft.clock, now, zone);
  if (draft.repeat === "weekly") return nextRunsPreview(draft.days, draft.clock, now, zone);
  return trigger ? describeTrigger(trigger, "compact") : "";
}
