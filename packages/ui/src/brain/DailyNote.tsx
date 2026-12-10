import { useEffect, useRef, useState, type ReactNode } from "react";
import { CheckCircle2, ChevronLeft, ChevronRight, Circle, NotebookPen, Rabbit } from "lucide-react";
import { brainErrorCopy, type BrainDailyResponse } from "@matrix-os/contracts/brain";
import { formatShortcut } from "../studio/primitives/primitive-model.js";
import { BRAIN_CAPTURE_SHORTCUT } from "./capture-request.js";
import { BrainRequestError, type BrainClient } from "./brain-client.js";
import { useDelayedFlag } from "./use-delayed-flag.js";
import { shiftDate } from "./brain-format.js";
import { MonthCalendar } from "./MonthCalendar.js";

export interface DailyNoteProps {
  client: Pick<BrainClient, "daily" | "vault">;
  date: string;
  today: string;
  /** Bumps on every note change; the side panels reload after it. */
  changeSeq: number;
  /** The note editor for the day's note, rendered by the surface from its store. */
  editor: ReactNode;
  toolbarActions?: ReactNode;
  onOpened(path: string): void;
  onOpenNote(path: string): void;
  onChangeDate(date: string): void;
  onCapture(): void;
}

function weekday(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, { weekday: "long", timeZone: "UTC" });
}

function longDate(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
}

function timeOf(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

const CHANNEL_LABEL: Record<BrainDailyResponse["captured"][number]["channel"], string> = {
  overlay: "Capture", app: "Capture", chat: "Chat", telegram: "Telegram", whatsapp: "WhatsApp", share_sheet: "Share sheet", voice: "Voice",
};

function errorText(error: unknown): string {
  return brainErrorCopy(error instanceof BrainRequestError ? error.code : undefined);
}

/** Opens (creating once from the template) and reloads the day's note and panels. */
function useDaily(client: Pick<BrainClient, "daily">, date: string, changeSeq: number, onOpened: (path: string) => void) {
  const [daily, setDaily] = useState<BrainDailyResponse | null>(null);
  const [error, setError] = useState<{ date: string; message: string } | null>(null);
  const opened = useRef<string | null>(null);
  const onOpenedRef = useRef(onOpened);
  useEffect(() => { onOpenedRef.current = onOpened; });
  useEffect(() => {
    let cancelled = false;
    const first = opened.current !== date;
    (first ? client.daily.open(date) : client.daily.get(date)).then((next) => {
      if (cancelled) return;
      setDaily(next);
      setError(null);
      if (first) { opened.current = date; onOpenedRef.current(next.path); }
    }, (failure: unknown) => { if (!cancelled) setError({ date, message: errorText(failure) }); });
    return () => { cancelled = true; };
  }, [client, date, changeSeq]);
  return { daily: daily?.date === date ? daily : null, error: error?.date === date ? error.message : null };
}

interface PanelsProps {
  daily: BrainDailyResponse;
  client: Pick<BrainClient, "vault">;
  today: string;
  changeSeq: number;
  onOpenNote(path: string): void;
  onChangeDate(date: string): void;
}

function Captures({ captured, heading, onCapture }: { captured: BrainDailyResponse["captured"]; heading: string; onCapture(): void }) {
  return (
    <section className="mxb-daily__entries" aria-label={heading}>
      <h3 className="mxb-daily__heading">{heading}</h3>
      {captured.length === 0 ? (
        <p className="mxb-daily__empty">Nothing captured yet. <button type="button" className="mxb-link" onClick={onCapture}>Capture something</button></p>
      ) : (
        <ul className="mxb-daily__list">
          {captured.map((entry) => (
            <li key={entry.id} className="mxb-daily__capture">
              <span className="mxb-daily__meta">{CHANNEL_LABEL[entry.channel]} · {timeOf(entry.createdAt)}</span>
              <span>{entry.text}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Panels({ daily, client, today, changeSeq, onOpenNote, onChangeDate }: PanelsProps) {
  const brief = !daily.unavailablePanels.includes("brief") && daily.brief;
  return (
    <aside className="mxb-daily__side" aria-label="Daily context">
      <MonthCalendar key={daily.date} client={client} date={daily.date} today={today} changeSeq={changeSeq} onPick={onChangeDate} />
      {brief && (
        <section className="mxb-daily__panel" aria-label={brief.title}>
          <div className="mxb-daily__brief-head">
            <Rabbit size={24} aria-hidden="true" />
            <span><strong>{brief.title}</strong><span className="mxb-daily__meta">{brief.sourceLabel}</span></span>
          </div>
          <p className="mxb-daily__brief-text">{brief.text}</p>
        </section>
      )}
      {daily.onThisDay.length > 0 && (
        <section className="mxb-daily__panel" aria-label="On this day">
          {daily.onThisDay.map((entry) => (
            <button key={entry.path} type="button" className="mxb-daily__memory" onClick={() => onOpenNote(entry.path)}>
              <span className="mxb-daily__meta">On this day · {entry.date.slice(0, 4)}</span>
              <span>{entry.excerpt || "Open that day's note"}</span>
            </button>
          ))}
        </section>
      )}
    </aside>
  );
}

function DayEntries({ daily, isToday, onCapture }: { daily: BrainDailyResponse; isToday: boolean; onCapture(): void }) {
  const calendar = !daily.unavailablePanels.includes("calendar") && daily.calendar;
  const tasks = !daily.unavailablePanels.includes("tasks") && daily.tasks;
  return (
    <>
      {calendar && calendar.length > 0 && (
        <section className="mxb-daily__entries" aria-label="From your calendar">
          <h3 className="mxb-daily__heading">From your calendar</h3>
          <ul className="mxb-daily__events">
            {calendar.map((event) => (
              <li key={event.id}><time dateTime={event.startsAt}>{timeOf(event.startsAt)}</time><span>{event.title}</span></li>
            ))}
          </ul>
        </section>
      )}
      <Captures captured={daily.captured} heading={isToday ? "Captured today" : "Captures"} onCapture={onCapture} />
      {tasks && tasks.length > 0 && (
        <section className="mxb-daily__entries" aria-label="Tasks">
          <h3 className="mxb-daily__heading">Tasks</h3>
          <ul className="mxb-daily__events">
            {tasks.map((task) => (
              <li key={task.id}>
                {task.done ? <CheckCircle2 size={14} aria-label="Done" /> : <Circle size={14} aria-label="To do" />}
                <span>{task.title}</span><span className="mxb-daily__meta">{task.sourceLabel}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** Daily note A3 with its Markdown editor and available context. */
export function DailyNote({ client, date, today, changeSeq, editor, toolbarActions, onOpened, onOpenNote, onChangeDate, onCapture }: DailyNoteProps) {
  const { daily, error } = useDaily(client, date, changeSeq, onOpened);
  const showSkeleton = useDelayedFlag(!daily && !error);
  return (
    <section className="mxb-daily" aria-label={`Daily note ${date}`}>
      <header className="mxb-daily__bar">
        <span className="mxb-daily__crumb">Daily / {date}</span>
        <span className="mxb-daily__weekday">{weekday(date)}</span>
        <span className="mxb-note__spacer" />
        {toolbarActions}
        <button type="button" className="mxb-icon-button" aria-label="Previous day" onClick={() => onChangeDate(shiftDate(date, -1))}><ChevronLeft size={15} aria-hidden="true" /></button>
        <button type="button" className="mxb-icon-button" aria-label="Next day" onClick={() => onChangeDate(shiftDate(date, 1))}><ChevronRight size={15} aria-hidden="true" /></button>
        <button type="button" className="mxb-button" disabled={date === today} onClick={() => onChangeDate(today)}>Today</button>
        {!toolbarActions && <button type="button" className="mxb-button" onClick={onCapture} title={`Capture to Brain (${formatShortcut(BRAIN_CAPTURE_SHORTCUT)})`}><NotebookPen size={14} aria-hidden="true" /> Capture</button>}
      </header>
      <div className="mxb-daily__body">
        <section className="mxb-daily__note" aria-label="Day’s entries">
          <h1 className="mxb-daily__title">{longDate(date)}</h1>
          {error && <p className="mxb-search__note mxb-search__note--error" role="alert">{error}</p>}
          {daily ? <><DayEntries daily={daily} isToday={date === today} onCapture={onCapture} /><div className="mxb-daily__editor">{editor}</div></> : showSkeleton && <div className="mxb-skeleton" />}
        </section>
        {daily && <Panels daily={daily} client={client} today={today} changeSeq={changeSeq} onOpenNote={onOpenNote} onChangeDate={onChangeDate} />}
      </div>
    </section>
  );
}
