import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import type { InterviewAnalytics } from "@matrix-os/contracts/discovery";
import { DiscoveryClientError, type DiscoveryClient } from "../client/discovery-client.js";

function AnalyticsSessions({ data }: { data: InterviewAnalytics }) {
  return (
    data.sessions.length ? (
      <table className="mdisc-table"><thead><tr><th scope="col">Interview</th><th scope="col">State</th><th scope="col">Length</th><th scope="col">Started</th></tr></thead>
        <tbody>{data.sessions.map((s) => <tr key={`${s.at}-${s.interviewTitle}-${s.state}`}><td>{s.interviewTitle}</td><td>{s.state}</td><td>{s.minutes === null ? "—" : `${s.minutes} min`}</td><td>{new Date(s.at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</td></tr>)}</tbody>
      </table>
    ) : <p className="mdisc-muted">No sessions in this window.</p>
  );
}

function AnalyticsOverview({ data }: { data: InterviewAnalytics }) {
  const max = Math.max(1, ...data.perWeek.map((w) => w.completed));
  return (
        <>
          <div className="mdisc-stats">
            {[
              { label: "Started", value: data.started, detail: "in this window" },
              { label: "Completed", value: data.completed, detail: "shared by the person" },
              { label: "Average length", value: data.averageMinutes === null ? "—" : `${data.averageMinutes} min`, detail: data.targetMinutes === null ? "no target yet" : `target ${data.targetMinutes} min` },
              { label: "Abandoned", value: data.abandoned, detail: "resume link sent" },
              { label: "Declined", value: data.declined, detail: "said no to recording" },
            ].map((s) => <div key={s.label} className="mdisc-stat mdisc-stat-static"><span className="mdisc-stat-label">{s.label}</span><span className="mdisc-stat-value">{s.value}</span><span className="mdisc-stat-detail">{s.detail}</span></div>)}
          </div>
          <div className="mdisc-row">
            <section className="mdisc-card">
              <h3>Completions per week</h3>
              <ol className="mdisc-weeks">{data.perWeek.map((w) => <li key={w.weekStart}><span className="mdisc-week-bar" style={{ height: `${Math.round((w.completed / max) * 100)}%` }} aria-hidden="true" /><span className="mdisc-muted mdisc-small">{w.weekStart.slice(5)}</span><span className="sr-only">{w.completed} completed</span><span>{w.completed}</span></li>)}</ol>
            </section>
            <section className="mdisc-card">
              <h3>Progress per interview</h3>
              {data.perInterview.length ? (
                <ul className="mdisc-coverage-list">{data.perInterview.map((i) => (
                  <li key={i.interviewId}>
                    <span>{i.title || "Untitled"} <span className="mdisc-muted">· {i.programmeTitle}</span></span><span className="mdisc-muted">{i.done} of {i.invited}</span>
                    <span className="mdisc-bar mdisc-bar-wide"><span style={{ width: `${i.invited ? Math.round((i.done / i.invited) * 100) : 0}%` }} /></span>
                  </li>
                ))}</ul>
              ) : <p className="mdisc-muted">No published interviews yet.</p>}
            </section>
          </div>
        </>
  );
}

/** 78.8 Interviews analytics: "All programmes · last 6 weeks" by default, or one programme. Counts and states only. */
export function InterviewAnalyticsView({ client, programmeId, programmeTitle, onBack }: { client: DiscoveryClient; programmeId: string; programmeTitle: string; onBack: () => void }) {
  const [scope, setScope] = useState<"all" | "programme">("all");
  const [tab, setTab] = useState<"overview" | "sessions">("overview");
  const [data, setData] = useState<InterviewAnalytics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const scoped = scope === "all" ? null : programmeId;

  useEffect(() => {
    const controller = new AbortController();
    client.analytics.interviews(scoped, controller.signal).then((next) => { if (!controller.signal.aborted) setData(next); }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
    });
    return () => controller.abort();
  }, [client, scoped]);

  return (
    <div className="mdisc-results">
      <header className="mdisc-card-head">
        <button type="button" className="mdisc-link" onClick={onBack}>Interviews</button>
        <span className="mdisc-muted">/</span>
        <h3>Analytics</h3>
        <select aria-label="Scope" value={scope} onChange={(e) => setScope(e.target.value as "all" | "programme")}>
          <option value="all">All programmes · last 6 weeks</option>
          <option value="programme">{programmeTitle} · last 6 weeks</option>
        </select>
        <a className="mdisc-button mdisc-push" href={client.analytics.interviewsCsvUrl(scoped)} download><Download size={14} aria-hidden="true" /> Export CSV</a>
      </header>
      <div className="mdisc-tabs" role="tablist" aria-label="Analytics">
        <button type="button" role="tab" aria-selected={tab === "overview"} onClick={() => setTab("overview")}>Overview</button>
        <button type="button" role="tab" aria-selected={tab === "sessions"} onClick={() => setTab("sessions")}>Sessions</button>
      </div>
      {error ? <p className="mdisc-error" role="alert">{error}</p> : null}
      {!data ? null : tab === "sessions" ? <AnalyticsSessions data={data} /> : <AnalyticsOverview data={data} />}
    </div>
  );
}
