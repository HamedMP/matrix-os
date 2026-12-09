import { CalendarClock } from "lucide-react";
import { useEffect, useState } from "react";
import { useClient } from "@/platform/client";
import { shellContext } from "@/platform/shell-context";
import { useComputers } from "@/platform/use-computers";
import { Button, cx, Dialog, Field, Icon, Input, SegmentedControl, Select, Textarea } from "@matrix-os/studio-ui";
import { computerBase, createJob, cronErrorMessage, type CronScheduleInput } from "./cron-api";
import { LOCAL_ZONE, useSchedulesUi } from "./data";
import { cronForDays, nextRunsPreview, simpleCron, validZone } from "./schedule-time";

type Repeat = "once" | "hourly" | "daily" | "weekly" | "cron";
const DAYS = [{ d: 1, l: "M" }, { d: 2, l: "T" }, { d: 3, l: "W" }, { d: 4, l: "T" }, { d: 5, l: "F" }, { d: 6, l: "S" }, { d: 0, l: "S" }] as const;
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const ZONES = [...new Set([LOCAL_ZONE, "UTC", "Europe/London", "Europe/Berlin", "Europe/Stockholm", "America/New_York", "America/Chicago", "America/Los_Angeles", "Asia/Tokyo", "Asia/Singapore", "Australia/Sydney"])];
const HOURS = ["1", "2", "3", "6", "12"] as const;

/** The form as the gateway's schedule: one place that turns the controls into `/api/cron`'s shape. Exported for tests. */
export function scheduleFromForm(form: { repeat: Repeat; days: readonly number[]; at: string; zone: string; cron: string; date: string; everyHours: string }): CronScheduleInput | { error: string } {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(form.at) && form.repeat !== "hourly" && form.repeat !== "cron") return { error: "Pick a time like 09:00." };
  if (!validZone(form.zone)) return { error: "Pick a time zone." };
  switch (form.repeat) {
    case "hourly": return { type: "interval", intervalMs: Number(form.everyHours) * 3_600_000 };
    case "daily": return { type: "cron", cron: cronForDays([0, 1, 2, 3, 4, 5, 6], form.at), timezone: form.zone };
    case "weekly": return form.days.length ? { type: "cron", cron: cronForDays(form.days, form.at), timezone: form.zone } : { error: "Pick at least one day." };
    case "cron": {
      const fields = form.cron.trim().split(/\s+/);
      if (fields.length !== 5 || fields.some((field) => !/^[\d*,/-]+$/.test(field))) return { error: "Use five cron fields, like 0 9 * * 1-5." };
      return { type: "cron", cron: fields.join(" "), timezone: form.zone };
    }
    case "once": {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date)) return { error: "Pick a date." };
      const at = zonedToIso(form.date, form.at, form.zone);
      return at ? { type: "once", at } : { error: "Pick a date and time." };
    }
  }
}

/** "2026-12-12" 09:00 in a zone, as an ISO instant. */
function zonedToIso(date: string, clock: string, zone: string): string | null {
  const guess = new Date(`${date}T${clock}:00Z`);
  if (Number.isNaN(guess.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(guess);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "00";
  const seen = Date.UTC(Number(get("year")), Number(get("month")) - 1, Number(get("day")), Number(get("hour")) % 24, Number(get("minute")));
  return new Date(guess.getTime() + (guess.getTime() - seen)).toISOString();
}

function formFrom(schedule: CronScheduleInput | undefined) {
  const base = { repeat: "weekly" as Repeat, days: [1, 2, 3, 4, 5] as number[], at: "09:00", zone: LOCAL_ZONE, cron: "0 9 * * 1-5", date: "", everyHours: "1" };
  if (!schedule) return base;
  if (schedule.type === "interval") return { ...base, repeat: "hourly" as Repeat, everyHours: String(Math.max(1, Math.round(schedule.intervalMs / 3_600_000))) };
  if (schedule.type === "once") return { ...base, repeat: "once" as Repeat };
  const simple = simpleCron(schedule.cron);
  const zone = schedule.timezone ?? LOCAL_ZONE;
  if (!simple) return { ...base, repeat: "cron" as Repeat, cron: schedule.cron, zone };
  const at = `${String(simple.hour).padStart(2, "0")}:${String(simple.minute).padStart(2, "0")}`;
  return { ...base, repeat: (simple.days.length === 7 ? "daily" : "weekly") as Repeat, days: simple.days, at, zone, cron: schedule.cron };
}

/** New schedule (3e.3 `3045:8318`): what Matrix should do, on which computer, when, in which time zone. */
export function NewScheduleDialog() {
  const client = useClient();
  const { computers } = useComputers();
  const draft = useSchedulesUi((state) => state.draft);
  const close = useSchedulesUi((state) => state.closeDraft);
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const [slot, setSlot] = useState("primary");
  const [form, setForm] = useState(formFrom(undefined));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!draft) return;
    setName(draft.name);
    setMessage(draft.message);
    setSlot(draft.slot ?? computers.find((computer) => computer.health === "online" && computer.kind !== "this-mac")?.slot ?? "primary");
    setForm(formFrom(draft.schedule));
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset once per open.
  }, [draft]);

  const schedule = scheduleFromForm(form);
  const preview = "error" in schedule ? "" : schedule.type === "cron" ? nextRunsPreview(schedule.cron, form.zone, new Date())
    : schedule.type === "interval" ? `every ${form.everyHours} h from now` : form.date ? `${form.date} ${form.at}` : "";
  const computerOptions = (computers.length ? computers : [{ slot: "primary", label: "Main computer", health: "online" as const }])
    .map((computer) => ({ value: computer.slot, label: computer.label, ...(computer.health !== "online" ? { hint: computer.health, disabled: computer.health === "offline" } : {}) }));
  const set = (patch: Partial<typeof form>) => setForm((current) => ({ ...current, ...patch }));

  const create = async () => {
    if (!name.trim()) return setError("Name the schedule.");
    if (!message.trim()) return setError("Say what to do.");
    if ("error" in schedule) return setError(schedule.error);
    setBusy(true);
    setError(null);
    try {
      await createJob(await computerBase(client, slot), { name: name.trim().slice(0, 120), message: message.trim().slice(0, 4000), schedule });
      close();
      shellContext(client).notify({ tone: "success", title: `${name.trim()} scheduled`, ...(preview ? { body: `Next: ${preview}` } : {}) });
    } catch (failure: unknown) {
      setError(cronErrorMessage(failure, "create"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={draft !== null} onClose={close} title="New schedule" width={620}
      footer={<>
        <span className="min-w-0 flex-1" />
        <Button variant="ghost" onClick={close}>Cancel</Button>
        <Button variant="primary" disabled={busy} onClick={() => void create()}>{busy ? "Creating…" : "Create schedule"}</Button>
      </>}>
      <div className="flex flex-col gap-3">
        <Field label="Name">{(id) => <Input id={id} value={name} maxLength={120} placeholder="Weekday repo audit" onChange={(event) => setName(event.target.value)} />}</Field>
        <Field label="What to do">{(id) => <Textarea id={id} rows={4} value={message} maxLength={4000} placeholder="Check dependencies for security updates and list risky open PRs." onChange={(event) => setMessage(event.target.value)} />}</Field>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Runs on">{() => <Select label="Runs on" value={slot} onChange={setSlot} options={computerOptions} className="w-full" />}</Field>
        </div>
        <Field label="Repeat">{() => (
          <SegmentedControl<Repeat> label="Repeat" value={form.repeat} onChange={(repeat) => set({ repeat })} size="lg" className="w-full"
            options={[{ value: "once", label: "Once" }, { value: "hourly", label: "Hourly" }, { value: "daily", label: "Daily" }, { value: "weekly", label: "Weekly" }, { value: "cron", label: "Cron" }]} />
        )}</Field>
        <div className="grid grid-cols-3 gap-3">
          {form.repeat === "weekly" ? (
            <Field label="On">{() => (
              <span role="group" aria-label="Days" className="flex gap-1">
                {DAYS.map(({ d, l }) => {
                  const on = form.days.includes(d);
                  return (
                    <button key={d} type="button" aria-pressed={on} aria-label={DAY_NAMES[d]} onClick={() => set({ days: on ? form.days.filter((x) => x !== d) : [...form.days, d] })}
                      className={cx("type-caption-medium size-7 rounded-md border", on ? "border-action-primary bg-action-primary text-action-primary-fg" : "border-border-default bg-surface-base text-text-muted hover:bg-surface-hover")}>{l}</button>
                  );
                })}
              </span>
            )}</Field>
          ) : form.repeat === "once" ? (
            <Field label="On">{(id) => <Input id={id} type="date" value={form.date} onChange={(event) => set({ date: event.target.value })} />}</Field>
          ) : form.repeat === "hourly" ? (
            <Field label="Every">{() => <Select label="Every" value={form.everyHours as (typeof HOURS)[number]} onChange={(everyHours) => set({ everyHours })} options={HOURS.map((h) => ({ value: h, label: h === "1" ? "1 hour" : `${h} hours` }))} className="w-full" />}</Field>
          ) : form.repeat === "cron" ? (
            <Field label="Cron">{(id) => <Input id={id} value={form.cron} maxLength={128} className="font-mono" placeholder="0 9 * * 1-5" onChange={(event) => set({ cron: event.target.value })} />}</Field>
          ) : <span />}
          {form.repeat === "hourly" || form.repeat === "cron" ? <span /> : (
            <Field label="At">{(id) => <Input id={id} type="time" value={form.at} className="w-[90px]" onChange={(event) => set({ at: event.target.value })} />}</Field>
          )}
          {form.repeat === "hourly" ? <span /> : (
            <Field label="Time zone">{() => <Select label="Time zone" value={form.zone} onChange={(zone) => set({ zone })} options={ZONES.map((zone) => ({ value: zone, label: zone }))} className="w-full" />}</Field>
          )}
        </div>
        <div className="type-small flex h-8 items-center gap-2 rounded-md bg-surface-sunken px-3 text-text-muted">
          <Icon icon={CalendarClock} size={14} />
          {"error" in schedule ? schedule.error : `Next: ${preview || "—"} · runs while you're offline`}
        </div>
        {error ? <p role="alert" className="type-small m-0 text-tint-text-failed">{error}</p> : null}
      </div>
    </Dialog>
  );
}
