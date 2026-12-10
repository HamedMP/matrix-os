/**
 * The Calendar Today home (Figma H.4 `3166:135354`, CAL-3), shown before
 * Week/Month/Agenda when `studio_v2 && studio_v2_office` is on: today's
 * timeline with Now and free gaps, the agent proposals to approve, and what
 * comes next. Approve and Move open the composer; nothing is created or sent
 * until the owner saves there. Decline waits 5 s with Undo before it applies.
 */
import { CalendarClock, CalendarDays, CalendarRange, Grid2x2, House, List, Plug, Plus, Users } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { AppFrame, AskRabbitBox, EmptyHome, connectAppsHint } from "../../../../_shared/office-ui";
import { instantToMs, type CalendarEvent } from "../../../../_shared/office-accounts/types/calendar";
import { MAX_REQUEST_CHARS } from "../../agent/prompt";
import { eventReadKey, type CalendarEventRead, type CalendarState, type CalendarStore } from "../../model";
import { addDays, dayKeyAt, dayStartMs, instantAtWall } from "../../model/dates";
import type { CalendarView } from "../../model/ranges";
import { CalendarVisibilityList } from "../CalendarRail";
import { formatTime, formatWeekdayShort } from "../format";
import { freeBusyRows, todayTimeline, toApprove, uncheckedAccounts, upcoming, type TimelineEntry } from "./home-model";
import { DeclineFeedback } from "./DeclineFeedback";
import type { PendingDeclines } from "./pending-declines";
import "./calendar-home.css";

const RABBIT_SUGGESTIONS = ["Protect two focus blocks a day", "Move all 1:1s off Friday", "What's my week like?"] as const;

export { DECLINE_UNDO_MS } from "./pending-declines";

export interface CalendarHomeProps {
  /** The app's pending declines, so Decline and its Undo survive switching views. */
  declines: PendingDeclines;
  state: CalendarState;
  now: number;
  canCreate: boolean;
  onView: (view: CalendarView) => void;
  onNew: () => void;
  /** Opens the composer from a proposal (Approve and Move); the owner confirms there. */
  onProposal: (proposalId: string) => void;
  onDecline: CalendarStore["dismissProposal"];
  /** H.5: opens Settings → Integrations to connect a calendar. */
  onConnect?: () => boolean;
  /** Reads the connected accounts again (after the owner connected one in Settings). */
  onRecheckAccounts?: () => void;
  /**
   * Reads events for a range without moving the grid (the store's `readEventRange`), so
   * Upcoming covers the next days whatever view the grid was left in.
   */
  readEvents?: CalendarStore["readEventRange"];
  /** Shows or hides a calendar from Today's Calendars list; without it, Calendars opens the Week view. */
  onToggleCalendar?: CalendarStore["setCalendarVisible"];
  /** Ask a rabbit: opens the Agent with the request. Proposals come back drawn dashed for approval. */
  onAskRabbit?: (text: string) => void;
  /** Why the rabbit cannot help (AI not allowed for Calendar), shown instead of the request box; null when it can. */
  aiUnavailable?: string | null;
  /** The owner can submit after the host confirms AI access. */
  aiChecking?: boolean;
}

function minuteLabel(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

const NAV: Array<{ id: "today" | CalendarView; label: string; icon: ReactNode }> = [
  { id: "today", label: "Today", icon: <House size={16} /> },
  { id: "week", label: "Week", icon: <CalendarRange size={16} /> },
  { id: "month", label: "Month", icon: <Grid2x2 size={16} /> },
  { id: "agenda", label: "Agenda", icon: <List size={16} /> },
];

/** Upcoming looks this many days past today. */
export const UPCOMING_DAYS = 7;
/** Today reads its window again this often while it stays open. */
export const HOME_REFRESH_MS = 5 * 60_000;
/** A read older than this no longer counts as checked availability. */
const HOME_STALE_MS = 2 * HOME_REFRESH_MS;

/**
 * The home's own window, today's midnight through {@link UPCOMING_DAYS} more days, read
 * apart from the grid (whose range can miss today, e.g. a Mon–Fri week on a Saturday):
 * null while loading, "failed" when the read could not be made at all. Accounts the read could
 * not include come back in `uncovered`; the others still count.
 */
function useHomeEvents(read: CalendarHomeProps["readEvents"], state: CalendarState, now: number, retryKey: number): { events: CalendarEvent[]; uncovered: readonly string[] } | null | "failed" {
  const today = dayKeyAt(now, state.timeZone);
  const [loaded, setLoaded] = useState<CalendarEventRead | { key: string; events: "failed" } | null>(null);
  const { accountsStatus, timeZone } = state;
  const [start, end] = useMemo(() => [
    instantAtWall(today, 0, timeZone),
    instantAtWall(addDays(today, 1 + UPCOMING_DAYS), 0, timeZone),
  ], [today, timeZone]);
  const key = eventReadKey(start, end, timeZone, state.calendars);
  // Read again when the window comes back and every few minutes, so an open Today never keeps
  // showing an old read as current availability (Codex P1).
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const again = () => setRefresh((value) => value + 1);
    window.addEventListener("focus", again);
    const timer = setInterval(again, HOME_REFRESH_MS);
    return () => { window.removeEventListener("focus", again); clearInterval(timer); };
  }, []);
  // Read again after a load or a write settles, keyed by a signature (the read itself
  // updates the store's cache, so the events array alone would loop).
  const changed = `${state.eventsStatus}|${state.events.length}|${state.pendingEventIds.length}`;
  useEffect(() => {
    if (!read || accountsStatus !== "ready") return undefined;
    let live = true;
    read(start, end).then(
      (found) => { if (live && found.key === key) setLoaded(found); },
      (error: unknown) => {
        console.warn("[calendar] upcoming unavailable", error instanceof Error ? error.name : "UnknownError");
        if (live) setLoaded({ key, events: "failed" });
      },
    );
    return () => { live = false; };
  }, [read, key, start, end, accountsStatus, changed, refresh, retryKey]);
  if (accountsStatus === "error") return "failed";
  if (!read || loaded === null || loaded.key !== key || accountsStatus !== "ready") return null;
  // A cache hit keeps the original provider fetch time even when focus triggered another read.
  if (loaded.events === "failed") return "failed";
  if ("fetchedAt" in loaded && loaded.fetchedAt !== null && now - loaded.fetchedAt >= HOME_STALE_MS) return null;
  return { events: loaded.events, uncovered: "uncovered" in loaded ? loaded.uncovered ?? [] : [] };
}

export function CalendarHome({ state, now, canCreate, onView, onNew, onProposal, onDecline, onAskRabbit, onConnect, onRecheckAccounts, readEvents, onToggleCalendar, declines: pending, aiUnavailable = null, aiChecking = false }: CalendarHomeProps) {
  const { declining, start: startDecline } = pending;
  const [calendarsOpen, setCalendarsOpen] = useState(false);

  // Grid events can still display while the home's read catches up, without vouching for free time.
  const [retryKey, setRetryKey] = useState(0);
  const homeRead = useHomeEvents(readEvents, state, now, retryKey);
  // Retry lists the accounts again when that failed (for all or some), otherwise reads the home's own window.
  const retry = () => ((state.accountsStatus === "error" || state.unreadAccounts.length > 0) && onRecheckAccounts ? onRecheckAccounts() : setRetryKey((value) => value + 1));
  const readOk = homeRead !== null && homeRead !== "failed";
  const events = readOk ? homeRead.events : state.events;
  const uncovered = readOk ? homeRead.uncovered : null;
  // Accounts whose read failed get a Retry; the loaded events stay (a hidden calendar needs none).
  const retryButton = <button type="button" className="oui-button oui-button--ghost" onClick={retry}>Retry</button>;
  // A declined proposal waiting out its Undo is gone from every surface (Codex P1).
  const proposals = useMemo(() => state.proposals.filter((proposal) => !declining.includes(proposal.id)), [state.proposals, declining]);
  // An account counts as checked only when every one of its calendars is shown and its events loaded.
  const homeStatus = readOk ? "ready" : homeRead === "failed" ? "error" : "loading";
  // One account failing never blanks the home (CAL-3): only the accounts the read left out are unchecked.
  const unchecked = useMemo(() => uncheckedAccounts({
    accounts: state.accounts, calendars: state.calendars, unreadAccounts: [...state.unreadAccounts, ...(uncovered ?? [])], eventsStatus: homeStatus,
  }), [state.accounts, state.calendars, state.unreadAccounts, uncovered, homeStatus]);
  // Accounts past the connection cap were never read at all (`accountsOmitted`): nothing is vouched for.
  const allCovered = unchecked.length === 0 && !state.accountsOmitted;
  const answered = readOk && state.accountsStatus === "ready" && allCovered;
  const timeline = useMemo(() => todayTimeline({ events, proposals, timeZone: state.timeZone, now, allAccountsAnswered: answered }),
    [events, proposals, state.timeZone, now, answered]);
  // Clashes are vouched for only inside the window read, with every account covered.
  const checkedUntil = answered ? dayStartMs(addDays(dayKeyAt(now, state.timeZone), 1 + UPCOMING_DAYS), state.timeZone) : now;
  const approvals = useMemo(() => toApprove(proposals, events, now, state.timeZone, checkedUntil), [proposals, events, now, state.timeZone, checkedUntil]);
  const upcomingEvents = readOk ? homeRead.events : null;
  const next = useMemo(() => upcoming(upcomingEvents ?? [], proposals, state.timeZone, now), [upcomingEvents, proposals, state.timeZone, now]);
  const visibleCalendars = state.calendars.filter((calendar) => calendar.visible).length;
  const freeBusy = useMemo(() => freeBusyRows({
    accounts: state.accounts, calendars: state.calendars, events, unreadAccounts: unchecked, timeZone: state.timeZone, now,
  }), [state.accounts, state.calendars, events, unchecked, state.timeZone, now]);
  const todayLabel = useMemo(() => new Intl.DateTimeFormat(undefined, { timeZone: state.timeZone, weekday: "short", month: "short", day: "numeric" }).format(new Date(now)), [state.timeZone, now]);

  const nav = (
    <div className="cal-home__nav">
      <ul>
        {NAV.map((entry) => (
          <li key={entry.id}>
            <button type="button" className="oui-home__nav-item" aria-current={entry.id === "today" ? "page" : undefined}
              onClick={() => (entry.id === "today" ? undefined : onView(entry.id))}>
              <span aria-hidden="true">{entry.icon}</span><span className="oui-home__nav-label">{entry.label}</span>
            </button>
          </li>
        ))}
        <li>
          <button type="button" className="oui-home__nav-item"
            {...(onToggleCalendar ? { "aria-expanded": calendarsOpen, "aria-controls": "cal-home-calendars" } : {})}
            onClick={() => (onToggleCalendar ? setCalendarsOpen((open) => !open) : onView("week"))}>
            <span aria-hidden="true"><Users size={16} /></span><span className="oui-home__nav-label">Calendars</span>
            {state.accountsStatus === "ready" && <span className="oui-home__nav-count">{visibleCalendars}</span>}
          </button>
        </li>
      </ul>
      {onToggleCalendar && calendarsOpen && (
        <div id="cal-home-calendars" className="cal-home__calendars">
          <CalendarVisibilityList state={state} onToggle={onToggleCalendar} />
        </div>
      )}
    </div>
  );

  const actions = (
    <div className="oui-home__actions">
      <button type="button" className="oui-button" onClick={() => onView("week")}><CalendarDays size={15} aria-hidden="true" /> Open week view</button>
      <button type="button" className="oui-button oui-button--primary" onClick={onNew} disabled={!canCreate}><Plus size={15} aria-hidden="true" /> New event</button>
    </div>
  );

  const rabbit = onAskRabbit && (
    <div className="cal-home__rabbit">
      <AskRabbitBox example="Find 1h with Ana & Theo" suggestions={RABBIT_SUGGESTIONS}
        onSubmit={onAskRabbit} unavailable={aiUnavailable} busy={aiChecking} maxLength={MAX_REQUEST_CHARS} />
    </div>
  );

  const row = (entry: TimelineEntry) => {
    if (entry.kind === "now") return <li key="now" className="cal-home__row cal-home__row--now"><time>{minuteLabel(entry.minute)}</time><span>Now</span></li>;
    if (entry.kind === "free") return <li key={entry.id} className="cal-home__row cal-home__row--free"><time>{minuteLabel(entry.minute)}</time><span>Free · {entry.minutes >= 60 ? `${Math.floor(entry.minutes / 60)} h${entry.minutes % 60 ? ` ${entry.minutes % 60} min` : ""}` : `${entry.minutes} min`}</span></li>;
    return (
      <li key={entry.id} className={`cal-home__row cal-home__row--${entry.kind}`} data-tentative={entry.tentative || undefined}>
        <time>{minuteLabel(entry.minute)}</time>
        <span className="cal-home__row-body">
          <span className="cal-home__row-title">{entry.title}</span>
          {entry.kind === "proposal" ? <span className="cal-home__row-sub">proposed by Assistant</span> : entry.tentative ? <span className="cal-home__row-sub">tentative</span> : null}
        </span>
      </li>
    );
  };

  return (
    <AppFrame className="cal-app" title="Calendar" titleIcon={<CalendarDays size={18} />} titleActions={actions} leftRail={nav} leftRailLabel="Calendar home">
      {/* No account known, also when listing them failed (a host with no calendar connected): H.5, not an events error. */}
      {(state.accountsStatus === "ready" || state.accountsStatus === "error") && state.accounts.length === 0 ? (
        <div className="cal-home cal-home--empty">
          {/* H.5: the card's "or ask a rabbit" opens the composer; without AI access it is hidden. */}
          <EmptyHome
            icon={<CalendarClock size={24} />}
            headline="Connect a calendar"
            description="See today, free-busy and proposals across your accounts."
            primary={{ label: "Connect a calendar", icon: <Plug size={14} aria-hidden="true" />, onClick: () => (onConnect ? onConnect() : false) }}
            hint={connectAppsHint("Google Calendar")}
            {...(onRecheckAccounts ? { secondary: { label: state.accountsStatus === "error" ? "Retry" : "Check again", onClick: onRecheckAccounts } } : {})}
            {...(rabbit && !aiUnavailable ? { rabbit } : {})}
            rabbitDisabled={aiChecking}
          />
          {aiUnavailable && <p className="oui-home__muted">{aiUnavailable}</p>}
          {state.accountsStatus === "error" && <p className="oui-home__muted" role="status">Couldn&apos;t check your calendar accounts.</p>}
        </div>
      ) : (
      <div className="cal-home">
        {rabbit}
        <section className="cal-home__card cal-home__today" aria-labelledby="cal-home-today">
          <h2 id="cal-home-today" className="oui-home__heading">Today <span className="oui-home__muted">{todayLabel}</span></h2>
          {homeStatus === "error" ? (
            <p className="oui-home__muted cal-home__error" role="alert">
              Couldn&apos;t load events. {retryButton}
            </p>
          ) : (
            <ol className="cal-home__timeline" aria-busy={homeStatus === "loading"}>{timeline.map(row)}</ol>
          )}
          {!answered && homeStatus === "ready" && unchecked.length > 0 && (
            <p className="oui-home__muted">Free time isn't shown: {unchecked.length === 1 ? "one account" : `${unchecked.length} accounts`} couldn't be fully checked (a calendar is hidden or couldn't be read).
              {(uncovered?.length ?? 0) > 0 && <> {retryButton}</>}</p>
          )}
          {!answered && homeStatus === "ready" && unchecked.length === 0 && state.accountsOmitted && (
            <p className="oui-home__muted">Free time isn't shown: some connected accounts are past the limit Calendar reads.</p>
          )}
        </section>
        <div className="cal-home__side">
          <section className="cal-home__card" aria-labelledby="cal-home-approve">
            <h2 id="cal-home-approve" className="oui-home__heading">To approve {approvals.length > 0 && <span className="cal-home__count">{approvals.length}</span>}</h2>
            {approvals.length === 0 ? (
              <p className="oui-home__muted" title="Rabbit time proposals show here.">Nothing to approve.</p>
            ) : (
              <ul className="cal-home__approvals">
                {approvals.map(({ proposal, clash, checked }) => (
                  <li key={proposal.id} className="cal-home__approval" data-proposal-id={proposal.id}>
                    <div className="cal-home__approval-head">
                      <span className="cal-home__tag">Proposed</span>
                      <span className="cal-home__approval-title">{proposal.title || "Proposed time"}</span>
                      <span className="oui-home__muted">{formatWeekdayShort(dayKeyAt(instantToMs(proposal.start), state.timeZone))} {formatTime(instantToMs(proposal.start), state.timeZone)}</span>
                    </div>
                    <p className="oui-home__muted">{clash ?? (checked ? (proposal.note || "Proposed by the Assistant.") : "Couldn't check clashes for this day.")}</p>
                    <div className="cal-home__approval-actions">
                      <button type="button" className="oui-button oui-button--primary" onClick={() => onProposal(proposal.id)}>Approve</button>
                      <button type="button" className="oui-button oui-button--ghost" onClick={() => onProposal(proposal.id)}>Move</button>
                      <button type="button" className="oui-button oui-button--ghost" onClick={() => startDecline(proposal)}>Decline</button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {freeBusy.length > 0 && (
            <section className="cal-home__card" aria-labelledby="cal-home-freebusy">
              <h2 id="cal-home-freebusy" className="oui-home__heading cal-home__split">Free-busy across accounts <span className="oui-home__muted">8 AM – 6 PM</span></h2>
              <ul className="cal-home__freebusy">
                {freeBusy.map((row) => (
                  <li key={row.accountId} className="cal-home__fb-row">
                    <span className="cal-home__fb-label">{row.label}</span>
                    {row.busy === null ? (
                      <span className="oui-home__muted">{homeStatus === "loading" ? "Checking…" : "couldn't check"}</span>
                    ) : (
                      <span className="cal-home__fb-track" role="img" aria-label={`${row.label}: ${row.busy.length} busy ${row.busy.length === 1 ? "block" : "blocks"} today`}>
                        {row.busy.map((bar, index) => <span key={index} className="cal-home__fb-bar" style={{ left: `${bar.from * 100}%`, width: `${(bar.to - bar.from) * 100}%` }} />)}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
          <section className="cal-home__card" aria-labelledby="cal-home-upcoming">
            <h2 id="cal-home-upcoming" className="oui-home__heading">Upcoming</h2>
            {/* Same coverage as free time: a hidden calendar, an unread or omitted account leaves meetings out (Codex r9). */}
            {readOk && !allCovered && <p className="oui-home__muted" role="status">Couldn&apos;t check every calendar for the next days.</p>}
            {homeRead === "failed" &&<p className="oui-home__muted" role="status">Couldn't check the next days.</p>}
            {next.length === 0 ? (
              <p className="oui-home__muted">{readOk && allCovered ? "Nothing else this week." : " "}</p>
            ) : (
              <ul className="cal-home__upcoming">
                {next.map((item) => (
                  <li key={item.id}>
                    <span className="cal-home__upcoming-day">{formatWeekdayShort(item.day)}</span>
                    <span>{item.title}{item.allDay ? "" : ` · ${formatTime(item.start, state.timeZone)}`}{item.proposed ? " (proposed)" : ""}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
        <DeclineFeedback pending={pending} attempts={state.proposalDeclines} onRetry={onDecline} />
      </div>
      )}
    </AppFrame>
  );
}
