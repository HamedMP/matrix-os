import { useCallback, useEffect, useState } from "react";
import { Download, Link2 } from "lucide-react";
import { MATURITY_AREA_LABELS, MATURITY_AREAS, MATURITY_LEVEL_LABELS, type ReportCompare, type ReportSnapshot } from "@matrix-os/contracts/discovery";
import { DiscoveryClientError, type DiscoveryClient } from "../client/discovery-client.js";

type Version = { version: number; createdAt: string; participants: number };
const messageOf = (cause: unknown) => (cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");

function ReportBody({ report, diff }: { report: ReportSnapshot; diff: ReportCompare | null }) {
  return (
    <article className="mdisc-card mdisc-idea mdisc-report-body" aria-label={`Report v${report.version}`}>
      <h3 id="mdisc-report-summary">Summary</h3>
      <ul>{report.summary.stats.map((s) => <li key={s.label}>{s.label}: {s.value}</li>)}</ul>
      <h4>Key findings</h4>
      {report.summary.keyFindings.length ? <ul>{report.summary.keyFindings.map((f) => <li key={f.key}>{f.statement} <span className="mdisc-muted">· {f.mentions}</span></li>)}</ul> : <p className="mdisc-muted">No shared findings yet.</p>}
      <h3 id="mdisc-report-maturity">Maturity</h3>
      {report.maturity ? (
        <>
          <p>{report.maturity.overall.toFixed(1)} / 5 · Level {report.maturity.level} {MATURITY_LEVEL_LABELS[report.maturity.level as keyof typeof MATURITY_LEVEL_LABELS]}</p>
          <ul>{MATURITY_AREAS.map((a) => <li key={a}>{MATURITY_AREA_LABELS[a]}: {report.maturity!.scores[a].toFixed(1)}</li>)}</ul>
        </>
      ) : <p className="mdisc-muted">No readiness answers yet.</p>}
      <h3 id="mdisc-report-next">Next steps</h3>
      {report.nextSteps.length ? <ol>{report.nextSteps.map((n) => <li key={n}>{n}</li>)}</ol> : <p className="mdisc-muted">No next steps yet.</p>}
      {diff?.previous ? (
        <>
          <h3>Compared with v{diff.previous}</h3>
          {diff.changes.length || diff.newFindings.length || diff.droppedFindings.length ? (
            <ul>
              {diff.changes.map((c) => <li key={c.label}>{c.label}: {c.before} → {c.after}</li>)}
              {diff.newFindings.map((f) => <li key={`new-${f}`}>New finding: {f}</li>)}
              {diff.droppedFindings.map((f) => <li key={`gone-${f}`}>No longer key: {f}</li>)}
            </ul>
          ) : <p className="mdisc-muted">Nothing changed since v{diff.previous}.</p>}
        </>
      ) : null}
    </article>
  );
}

/** 78.26 Report: immutable versions with participant counts, Sections outline, PDF, members-only link and compare. */
export function ReportView({ client, programmeId, isAdmin }: { client: DiscoveryClient; programmeId: string; isAdmin: boolean }) {
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [report, setReport] = useState<{ snapshot: ReportSnapshot; diff: ReportCompare } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadVersions = useCallback(async (signal?: AbortSignal) => {
    try {
      const items = (await client.reports.list(programmeId, signal)).items;
      if (signal?.aborted) return;
      setVersions(items);
      setSelected((current) => current ?? items[0]?.version ?? null);
    } catch (cause: unknown) {
      if (!signal?.aborted) setMessage(messageOf(cause));
    }
  }, [client, programmeId]);

  useEffect(() => {
    const controller = new AbortController();
    void loadVersions(controller.signal);
    return () => controller.abort();
  }, [loadVersions]);

  const loadReport = useCallback(async (version: number, signal: AbortSignal) => {
    try {
      const [snapshot, diff] = await Promise.all([client.reports.get(programmeId, version, signal), client.reports.compare(programmeId, version, signal)]);
      if (signal.aborted) return;
      setReport({ snapshot, diff });
    } catch (cause: unknown) {
      if (!signal.aborted) setMessage(messageOf(cause));
    }
  }, [client, programmeId]);

  useEffect(() => {
    if (selected === null) return;
    const controller = new AbortController();
    void loadReport(selected, controller.signal);
    return () => controller.abort();
  }, [loadReport, selected]);

  const create = async () => {
    setBusy(true);
    try {
      const created = await client.reports.create(programmeId);
      await loadVersions();
      setSelected(created.version);
      setMessage(null);
    } catch (cause: unknown) {
      setMessage(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  const copyLink = async () => {
    if (selected === null) return;
    try {
      await navigator.clipboard.writeText(client.reports.pdfUrl(programmeId, selected));
      setMessage("Link copied. Only members of your organisation can open it.");
    } catch (cause: unknown) {
      setMessage(cause instanceof Error && cause.name === "NotAllowedError" ? "Copying is blocked here. Download the PDF instead." : "Could not copy the link.");
    }
  };

  if (!versions) return message ? <p className="mdisc-error" role="alert">{message}</p> : null;
  return (
    <div className="mdisc-results mdisc-report-view">
      <header className="mdisc-card-head">
        <h3>Report</h3>
        {isAdmin ? <button type="button" className="mdisc-button mdisc-primary mdisc-push" disabled={busy} onClick={() => void create()}>Create report v{(versions[0]?.version ?? 0) + 1}</button> : null}
      </header>
      {message ? <p className="mdisc-muted" role="status">{message}</p> : null}
      {!versions.length ? (
        <div className="mdisc-empty-state"><strong>No report yet</strong><p className="mdisc-muted">A report is a snapshot of this programme you can share and compare later.</p></div>
      ) : (
        <div className="mdisc-row">
          <nav className="mdisc-interview-list" aria-label="Report versions and sections">
            <ul>
              {versions.map((v) => (
                <li key={v.version}>
                  <button type="button" className="mdisc-interview-row" aria-current={v.version === selected ? "true" : undefined} onClick={() => setSelected(v.version)}>
                    <strong>v{v.version}</strong>
                    <span className="mdisc-muted">{new Date(v.createdAt).toLocaleDateString()} · {v.participants} {v.participants === 1 ? "participant" : "participants"}</span>
                  </button>
                </li>
              ))}
            </ul>
            <p className="mdisc-eyebrow">Sections</p>
            <ul className="mdisc-muted"><li><a href="#mdisc-report-summary">Summary</a></li><li><a href="#mdisc-report-maturity">Maturity</a></li><li><a href="#mdisc-report-next">Next steps</a></li></ul>
          </nav>
          <div className="mdisc-results">
            {selected !== null ? (
              <div className="mdisc-inline-add">
                <a className="mdisc-button" href={client.reports.pdfUrl(programmeId, selected)} download><Download size={14} aria-hidden="true" /> Download PDF</a>
                <button type="button" className="mdisc-button" onClick={() => void copyLink()}><Link2 size={14} aria-hidden="true" /> Copy link (members only)</button>
              </div>
            ) : null}
            {report && report.snapshot.version === selected ? <ReportBody report={report.snapshot} diff={report.diff} /> : null}
          </div>
        </div>
      )}
    </div>
  );
}
