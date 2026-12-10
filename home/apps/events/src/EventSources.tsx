import type { EventItem } from "./model";

export interface EventSourcesData {
  upcoming: ReadonlyArray<EventItem & { source: EventSource }>;
  foundInMail: ReadonlyArray<{ id: string; title: string; date: string; detail: string }>;
  leaveBy?: { time: string; detail: string };
}

export type EventSource = "Calendar" | "Ticket in Mail" | "Birthdays" | "Mail" | "Brain note";

/** Displays source data from the D3 fixture while calendar writes have no app bridge. */
export function EventSources({ sources }: { sources?: EventSourcesData }) {
  return (
    <section aria-label="Mail suggestions">
      <h2 className="bp-label">Found in Mail, not in Calendar</h2>
      {!sources && <p className="bp-muted">Mail suggestions are unavailable. You can add events yourself.</p>}
      {sources && sources.foundInMail.length === 0 && <p className="bp-muted">No calendar suggestions from Mail.</p>}
      {sources && sources.foundInMail.length > 0 && (
        <div className="bp-list">
          {sources.foundInMail.map(event => (
            <article key={event.id} className="bp-card events-mail-card">
              <strong>{event.title} · {new Date(`${event.date}T00:00:00Z`).toLocaleDateString(undefined, { day: "numeric", month: "short", timeZone: "UTC" })}</strong>
              <p className="bp-muted">{event.detail}</p>
              <button type="button" className="bp-btn" disabled>Add to calendar</button>
            </article>
          ))}
          <p className="bp-note">Calendar editing is unavailable.</p>
        </div>
      )}
    </section>
  );
}
