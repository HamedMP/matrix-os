import { useEffect, useState } from "react";
import { RabbitWorkHoursSchema, type RabbitGraphRef, type RabbitWorkHours } from "@matrix-os/contracts/rabbits";
import { RabbitSelect } from "./RabbitSelect.js";
import { RabbitsClientError, type RabbitsClient } from "./rabbits-client.js";

/** The owner's other rabbits a new rabbit can report to (one page; a failure leaves only people and "No one"). */
export function useReportsToRabbits(client: Pick<RabbitsClient, "list">, exclude?: string): ReportsToRabbit[] {
  const [rabbits, setRabbits] = useState<ReportsToRabbit[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    client.list({ limit: 100 }, controller.signal).then(
      (page) => setRabbits(page.rabbits.filter((rabbit) => rabbit.rabbitId !== exclude).map((rabbit) => ({ rabbitId: rabbit.rabbitId, name: rabbit.name }))),
      (error: unknown) => {
        if (controller.signal.aborted) return;
        console.warn("[rabbits] reports-to rabbits unavailable", error instanceof RabbitsClientError ? error.code : "UnknownError");
      },
    );
    return () => { controller.abort(); };
  }, [client, exclude]);
  return rabbits;
}

/** Figma M6.10 "Works" and "Reports to" (decision log 429): shared by Hatch step 4, its review and the profile. */

const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const WEEKDAYS = [1, 2, 3, 4, 5];
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const clock = (value: string) => value.replace(/^0(\d)/, "$1");
const same = (left: readonly number[], right: readonly number[]) => left.length === right.length && left.every((day, index) => day === right[index]);

/** "Weekdays 9:00–18:00", "Every day 8:00–20:00", "Mon, Wed 9:30–24:00"; null is "Any time". */
export function formatWorkHours(hours: RabbitWorkHours | null | undefined): string {
  if (!hours) return "Any time";
  const days = same(hours.days, WEEKDAYS) ? "Weekdays" : same(hours.days, EVERY_DAY) ? "Every day" : hours.days.map((day) => DAY_SHORT[day]).join(", ");
  return `${days} ${clock(hours.start)}–${clock(hours.end)}`;
}

export interface ReportsToRabbit { rabbitId: string; name: string }

/** A person by name, one of the owner's rabbits by name, or "No one". */
export function formatReportsTo(ref: RabbitGraphRef | null | undefined, rabbits: readonly ReportsToRabbit[]): string {
  if (!ref) return "No one";
  if (ref.kind === "person") return ref.ref;
  return rabbits.find((rabbit) => rabbit.rabbitId === ref.ref)?.name ?? "A rabbit";
}

type Preset = "any" | "weekdays" | "every_day" | "custom";
const PRESETS: ReadonlyArray<{ value: Preset; label: string }> = [
  { value: "any", label: "Any time" },
  { value: "weekdays", label: "Weekdays 9:00–18:00" },
  { value: "every_day", label: "Every day 8:00–20:00" },
  { value: "custom", label: "Custom" },
];

function presetOf(hours: RabbitWorkHours | null): Preset {
  if (!hours) return "any";
  if (same(hours.days, WEEKDAYS) && hours.start === "09:00" && hours.end === "18:00") return "weekdays";
  if (same(hours.days, EVERY_DAY) && hours.start === "08:00" && hours.end === "20:00") return "every_day";
  return "custom";
}

/**
 * "Works": when the rabbit's routines may start. Routines due outside these hours wait for the next opening;
 * chats you start are never limited. Only contract-valid hours are sent; an end before the start says why.
 */
export function WorkHoursField({ value, onChange, timeZone, disabled }: {
  value: RabbitWorkHours | null;
  onChange: (value: RabbitWorkHours | null) => void;
  /** The owner's IANA zone; defaults to this device's. */
  timeZone?: string;
  disabled?: boolean;
}) {
  const tz = value?.tz ?? timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [custom, setCustom] = useState(() => presetOf(value) === "custom");
  const [draft, setDraft] = useState({ start: value?.start ?? "09:00", end: value?.end ?? "18:00" });
  const [invalid, setInvalid] = useState(false);
  const preset: Preset = custom ? "custom" : presetOf(value);
  const send = (next: RabbitWorkHours | null) => {
    if (next === null) { setInvalid(false); onChange(null); return; }
    const parsed = RabbitWorkHoursSchema.safeParse(next);
    setInvalid(!parsed.success);
    if (parsed.success) onChange(parsed.data);
  };
  const choose = (next: Preset) => {
    setCustom(next === "custom");
    if (next === "any") send(null);
    else if (next === "weekdays") { setDraft({ start: "09:00", end: "18:00" }); send({ days: WEEKDAYS, start: "09:00", end: "18:00", tz }); }
    else if (next === "every_day") { setDraft({ start: "08:00", end: "20:00" }); send({ days: EVERY_DAY, start: "08:00", end: "20:00", tz }); }
    else send({ days: value?.days ?? WEEKDAYS, start: draft.start, end: draft.end, tz });
  };
  const days = value?.days ?? WEEKDAYS;
  return (
    <div className="matrix-hatch-field matrix-rabbit-works">
      <span>Works</span>
      <RabbitSelect label="Works" value={preset} options={PRESETS} onChange={choose} disabled={disabled} />
      {preset === "custom" ? <div className="matrix-rabbit-works-custom">
        <div className="matrix-rabbit-works-days" role="group" aria-label="Work days">
          {DAY_SHORT.map((label, day) => (
            <label key={label}>
              <input type="checkbox" checked={days.includes(day)} disabled={disabled}
                onChange={(event) => send({ days: event.target.checked ? [...days, day] : days.filter((value) => value !== day), start: draft.start, end: draft.end, tz })} />
              {label}
            </label>
          ))}
        </div>
        <label>From <input type="time" aria-label="Works from" value={draft.start} disabled={disabled}
          onChange={(event) => { const start = event.target.value; setDraft((current) => ({ ...current, start })); send({ days, start, end: draft.end, tz }); }} /></label>
        <label>Until <input type="time" aria-label="Works until" value={draft.end} disabled={disabled}
          onChange={(event) => { const end = event.target.value; setDraft((current) => ({ ...current, end })); send({ days, start: draft.start, end, tz }); }} /></label>
      </div> : null}
      {invalid ? <p className="matrix-rabbit-empty-line" role="alert">Pick at least one day, and an end after the start.</p> : null}
      <p className="matrix-rabbit-caption">Routines wait outside these hours. Chats you start are never limited.</p>
    </div>
  );
}

const PERSON = "__person__";
const NOBODY = "__none__";

/** "Reports to": a person by name or one of the owner's rabbits. Saved as the rabbit's reports_to relationship. */
export function ReportsToField({ value, rabbits, onChange, disabled }: {
  value: RabbitGraphRef | null;
  rabbits: readonly ReportsToRabbit[];
  onChange: (value: RabbitGraphRef | null) => void;
  disabled?: boolean;
}) {
  const [personMode, setPersonMode] = useState(value?.kind === "person");
  const [name, setName] = useState(value?.kind === "person" ? value.ref : "");
  const selected = personMode ? PERSON : value?.kind === "rabbit" ? value.ref : NOBODY;
  const options = [{ value: NOBODY, label: "No one" }, ...rabbits.map((rabbit) => ({ value: rabbit.rabbitId, label: rabbit.name })), { value: PERSON, label: "A person…" }];
  const choose = (next: string) => {
    if (next === PERSON) { setPersonMode(true); return; }
    setPersonMode(false);
    onChange(next === NOBODY ? null : { kind: "rabbit", ref: next });
  };
  const commitName = () => {
    const trimmed = name.trim().slice(0, 80);
    onChange(trimmed ? { kind: "person", ref: trimmed } : null);
  };
  return (
    <div className="matrix-hatch-field matrix-rabbit-reports-to">
      <span>Reports to</span>
      <RabbitSelect label="Reports to" value={selected} options={options} onChange={choose} disabled={disabled} />
      {personMode ? <input aria-label="Person's name" placeholder="Name" maxLength={80} value={name} disabled={disabled}
        onChange={(event) => setName(event.target.value)} onBlur={commitName}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); commitName(); } }} /> : null}
    </div>
  );
}
