import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, NotebookPen } from "lucide-react";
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
  const [error, setError] = useState<string | null>(null);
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
    }, (failure: unknown) => { if (!cancelled) setError(errorText(failure)); });
    return () => { cancelled = true; };
  }, [client, date, changeSeq]);
  return { daily: daily?.date === date ? daily : null, error };
}

interface PanelsProps {
  daily: BrainDailyResponse;
  client: Pick<BrainClient, "vault">;
  today: string;
  changeSeq: number;
  onOpenNote(path: string): void;
  onCapture(): void;
  onChangeDate(date: string): void;
}

function Panels({ daily, client, today, changeSeq, onOpenNote, onCapture, onChangeDate }: PanelsProps) {
  return (
    <aside className="mxb-daily__side" aria-label="Today">
      <MonthCalendar key={daily.date} client={client} date={daily.date} today={today} changeSeq={changeSeq} onPick={onChangeDate} />
      <section className="mxb-daily__panel" aria-label="Captured today">
        <h3 className="mxb-daily__heading">Captured today</h3>
        {daily.captured.length === 0 ? (
          <p className="mxb-daily__empty">Nothing captured yet. <button type="button" className="mxb-link" onClick={onCapture}>Capture something</button></p>
        ) : (
          <ul className="mxb-daily__list">
            {daily.captured.map((entry) => (
              <li key={entry.id} className="mxb-daily__capture">
                <span className="mxb-daily__meta">{CHANNEL_LABEL[entry.channel]} · {timeOf(entry.createdAt)}</span>
                <span>{entry.text}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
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
      {/* Calendar, tasks and the morning brief render only once their producers report data;
          a panel listed in unavailablePanels is not shown at all. */}
    </aside>
  );
}

/** The daily note (A3): the day's Markdown note with Captured today and On this day beside it. */
export function DailyNote({ client, date, today, changeSeq, editor, onOpened, onOpenNote, onChangeDate, onCapture }: DailyNoteProps) {
  const { daily, error } = useDaily(client, date, changeSeq, onOpened);
  const showSkeleton = useDelayedFlag(!daily && !error);
  return (
    <section className="mxb-daily" aria-label={`Daily note ${date}`}>
      <header className="mxb-daily__bar">
        <span className="mxb-daily__crumb">Daily / {date}</span>
        <span className="mxb-daily__weekday">{weekday(date)}</span>
        <span className="mxb-note__spacer" />
        <button type="button" className="mxb-icon-button" aria-label="Previous day" onClick={() => onChangeDate(shiftDate(date, -1))}><ChevronLeft size={15} aria-hidden="true" /></button>
        <button type="button" className="mxb-icon-button" aria-label="Next day" onClick={() => onChangeDate(shiftDate(date, 1))}><ChevronRight size={15} aria-hidden="true" /></button>
        <button type="button" className="mxb-button" disabled={date === today} onClick={() => onChangeDate(today)}>Today</button>
        <button type="button" className="mxb-button" onClick={onCapture} title={`Capture to Brain (${formatShortcut(BRAIN_CAPTURE_SHORTCUT)})`}><NotebookPen size={14} aria-hidden="true" /> Capture</button>
      </header>
      <div className="mxb-daily__body">
        <div className="mxb-daily__note">
          <h1 className="mxb-daily__title">{longDate(date)}</h1>
          {error && <p className="mxb-search__note mxb-search__note--error" role="alert">{error}</p>}
          {daily ? editor : showSkeleton && <div className="mxb-skeleton" />}
        </div>
        {daily && <Panels daily={daily} client={client} today={today} changeSeq={changeSeq} onOpenNote={onOpenNote} onCapture={onCapture} onChangeDate={onChangeDate} />}
      </div>
    </section>
  );
}
