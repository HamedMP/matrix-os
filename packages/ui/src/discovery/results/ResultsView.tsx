import { useCallback, useEffect, useState } from "react";
import { MessageSquareQuote, RefreshCw } from "lucide-react";
import { FINDING_KIND_LABELS, type Finding, type FindingKind, type InterviewResults } from "@matrix-os/contracts/discovery";
import { DiscoveryClientError, type DiscoveryClient } from "../client/discovery-client.js";
import { ANALYSIS_COPY, evidenceLabels, fullCoverageRatio, percent, topicRatio } from "./results-model.js";
import { AskNameDialog } from "./AskNameDialog.js";

const TABS: Array<{ id: "findings" | "steps" | "exceptions"; label: string; kinds: FindingKind[] | null }> = [
  { id: "findings", label: "Findings", kinds: null },
  { id: "steps", label: "Steps", kinds: ["step"] },
  { id: "exceptions", label: "Exceptions", kinds: ["exception"] },
];

/** 78.7 Results for one interview: shared sessions only, every finding with its evidence. */
export function ResultsView({ client, programmeId, interviewId }: { client: DiscoveryClient; programmeId: string; interviewId: string }) {
  const [results, setResults] = useState<InterviewResults | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>("findings");
  const [busy, setBusy] = useState(false);
  const [names, setNames] = useState<Map<string, { asked: number; revealed: number; declined: number }>>(new Map());
  const [asking, setAsking] = useState<Finding | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const [next, summary] = await Promise.all([client.results.get(programmeId, interviewId, signal), client.privacy.nameSummary(programmeId, interviewId, signal)]);
      setResults(next);
      setNames(new Map(summary.items.map((item) => [item.findingId, item])));
      setError(null);
    } catch (cause: unknown) {
      if (!signal?.aborted) setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
    }
  }, [client, programmeId, interviewId]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const rerun = async () => {
    setBusy(true);
    try {
      await client.results.rerun(programmeId, interviewId);
      await load();
    } catch (cause: unknown) {
      setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const askName = async (finding: Finding, reason: string) => {
    setBusy(true);
    try {
      const result = await client.privacy.askName(programmeId, finding.id, reason);
      setNotice(result.asked ? `Asked ${result.asked} ${result.asked === 1 ? "person" : "people"}` : "Everyone quoted here already chose; nobody new to ask");
      await load();
    } catch (cause: unknown) {
      setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
    } finally {
      setBusy(false);
      setAsking(null);
    }
  };

  const makeIdea = async (finding: Finding) => {
    try {
      await client.ideas.fromFinding(programmeId, finding.id);
      setNotice("Added to Opportunities");
    } catch (cause: unknown) {
      setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
    }
  };

  if (error && !results) return <p className="mdisc-error" role="alert">{error}</p>;
  if (!results) return null;
  if (results.shared === 0) {
    return <div className="mdisc-empty-state"><strong>No shared interviews yet</strong><p className="mdisc-muted">Results appear after people review and share their transcripts.</p></div>;
  }
  const kindList = TABS.find((t) => t.id === tab)?.kinds ?? null;
  const kinds = kindList ? new Set<FindingKind>(kindList) : null;
  const visible = kinds ? results.findings.filter((f) => kinds.has(f.kind)) : results.findings;
  const banner = ANALYSIS_COPY[results.analysis.status];
  return (
    <div className="mdisc-results">
      <header className="mdisc-card-head">
        <div className="mdisc-tabs" role="tablist" aria-label="Results">
          {TABS.map((t) => <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}>{t.label}</button>)}
        </div>
        <button type="button" className="mdisc-button mdisc-push" disabled={busy} onClick={() => void rerun()}><RefreshCw size={14} aria-hidden="true" /> Re-run analysis</button>
      </header>
      {banner ? <p className="mdisc-banner" role="status">{banner}</p> : null}
      {error ? <p className="mdisc-error" role="alert">{error}</p> : null}
      {notice ? <p className="mdisc-muted" role="status">{notice}</p> : null}
      <ResultStats results={results} />
      <div className="mdisc-row">
        <KeyFindings findings={visible} shared={results.shared} names={names} onAskName={setAsking} onMakeIdea={(finding) => void makeIdea(finding)} />
        <TopicCoverage results={results} />
      </div>
      {asking ? <AskNameDialog statement={asking.statement} busy={busy} onCancel={() => setAsking(null)} onAsk={(reason) => void askName(asking, reason)} /> : null}
    </div>
  );
}

function ResultStats({ results }: { results: InterviewResults }) {
  const exceptions = results.findings.filter((f) => f.kind === "exception").length;
  const stats = [
    { label: "Interviews", value: String(results.shared), detail: `shared of ${results.invited} invited` },
    { label: "Findings", value: String(results.findings.length), detail: results.findings.length ? "each with a quote" : results.analysis.status === "idle" ? "none found" : "waiting for analysis" },
    { label: "Exceptions", value: String(exceptions), detail: "not in the normal path" },
    { label: "Average length", value: results.averageMinutes === null ? "—" : `${results.averageMinutes} min`, detail: `target ${results.targetMinutes} min` },
    { label: "Coverage", value: percent(fullCoverageRatio(results)), detail: "of topics fully covered" },
  ];
  return (
    <div className="mdisc-stats">
      {stats.map((stat) => (
        <div key={stat.label} className="mdisc-stat mdisc-stat-static">
          <span className="mdisc-stat-label">{stat.label}</span>
          <span className="mdisc-stat-value">{stat.value}</span>
          <span className="mdisc-stat-detail">{stat.detail}</span>
        </div>
      ))}
    </div>
  );
}

function KeyFindings({ findings, shared, names, onAskName, onMakeIdea }: { findings: Finding[]; shared: number; names: Map<string, { asked: number; revealed: number; declined: number }>; onAskName: (finding: Finding) => void; onMakeIdea: (finding: Finding) => void }) {
  return (
    <section className="mdisc-card" aria-labelledby="mdisc-key-findings">
      <header className="mdisc-card-head"><h3 id="mdisc-key-findings">Key findings</h3><span className="mdisc-muted">sorted by how many people said it</span></header>
      {findings.length === 0 ? <p className="mdisc-muted">No findings here yet.</p> : (
        <ul className="mdisc-findings">
          {findings.map((finding) => (
            <li key={finding.id}>
              <div className="mdisc-finding-head">
                <strong>{finding.statement}</strong>
                <span className="mdisc-pill mdisc-pill-neutral">{FINDING_KIND_LABELS[finding.kind]}</span>
                <span className="mdisc-muted">{finding.mentionCount} of {shared}</span>
              </div>
              <div className="mdisc-chips">
                {evidenceLabels(finding).map((label) => <span key={label} className="mdisc-chip" title={finding.evidence.find((e) => e.attribution === label)?.quote}><MessageSquareQuote size={13} aria-hidden="true" />Quote · {label}</span>)}
                <NameRequestState state={names.get(finding.id)} onAsk={() => onAskName(finding)} />
                <button type="button" className="mdisc-link mdisc-small" onClick={() => onMakeIdea(finding)}>Make it an idea</button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function TopicCoverage({ results }: { results: InterviewResults }) {
  return (
    <section className="mdisc-card" aria-labelledby="mdisc-topic-coverage">
      <h3 id="mdisc-topic-coverage">Topic coverage</h3>
      <ul className="mdisc-coverage-list">
        {results.coverage.map((row) => {
          const ratio = topicRatio(row, results.shared);
          return (
            <li key={row.topicId}>
              <span>{row.title}</span><span className="mdisc-muted">{percent(ratio)}</span>
              <span className={`mdisc-bar mdisc-bar-wide ${ratio !== null && ratio < 0.6 ? "mdisc-bar-danger" : ""}`} role="progressbar" aria-label={`${row.title} coverage`} aria-valuemin={0} aria-valuemax={results.shared} aria-valuenow={row.full}>
                <span style={{ width: `${Math.round((ratio ?? 0) * 100)}%` }} />
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function NameRequestState({ state, onAsk }: { state: { asked: number; revealed: number; declined: number } | undefined; onAsk: () => void }) {
  if (!state) return <button type="button" className="mdisc-link mdisc-small" onClick={onAsk}>Ask to show name</button>;
  const parts = [state.asked ? `${state.asked} waiting` : null, state.revealed ? `${state.revealed} shown` : null, state.declined ? `${state.declined} kept hidden` : null].filter(Boolean);
  return <span className="mdisc-muted mdisc-small">Name request: {parts.join(" · ")}</span>;
}
