import { useEffect, useState } from "react";
import { MATURITY_AREA_LABELS, MATURITY_AREAS, MATURITY_LEVEL_LABELS, type Maturity } from "@matrix-os/contracts/discovery";
import { DiscoveryClientError, type DiscoveryClient } from "../client/discovery-client.js";

const LEVELS = [1, 2, 3, 4, 5] as const;

/** 78.25 Maturity: 6 areas × 5 levels, overall score, history and next actions. Nothing is shown before an answer. */
export function MaturityPanel({ client, programmeId, onStart }: { client: DiscoveryClient; programmeId: string; onStart: () => void }) {
  const [data, setData] = useState<Maturity | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    client.adoption.maturity(programmeId, controller.signal).then((next) => { if (!controller.signal.aborted) setData(next); }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
    });
    return () => controller.abort();
  }, [client, programmeId]);

  if (!data) return error ? <p className="mdisc-error" role="alert">{error}</p> : null;
  const scores = data.scores;
  if (!scores || data.level === null) {
    return (
      <div className="mdisc-empty-state">
        <strong>No maturity score yet</strong>
        <p className="mdisc-muted">Answer the readiness questions and the score appears here.</p>
        <button type="button" className="mdisc-button mdisc-primary" onClick={onStart}>Start readiness</button>
      </div>
    );
  }
  return (
    <div className="mdisc-results">
      <header className="mdisc-card-head">
        <h3>Maturity</h3>
        <strong>{data.overall?.toFixed(1)} / 5 · Level {data.level} {MATURITY_LEVEL_LABELS[data.level as keyof typeof MATURITY_LEVEL_LABELS]}</strong>
      </header>
      <table className="mdisc-table" aria-label="Maturity by area">
        <thead><tr><th scope="col">Area</th>{LEVELS.map((l) => <th key={l} scope="col">{MATURITY_LEVEL_LABELS[l]}</th>)}<th scope="col">Score</th></tr></thead>
        <tbody>
          {MATURITY_AREAS.map((area) => {
            const level = Math.max(1, Math.min(5, Math.ceil(scores[area])));
            return (
              <tr key={area}>
                <th scope="row">{MATURITY_AREA_LABELS[area]}</th>
                {LEVELS.map((l) => <td key={l} className={l <= level ? "mdisc-level-on" : "mdisc-level-off"} aria-hidden="true" />)}
                <td>{scores[area].toFixed(1)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {data.signals.length ? <ul className="mdisc-muted">{data.signals.map((s) => <li key={s.area}>{MATURITY_AREA_LABELS[s.area]} {s.effect}</li>)}</ul> : null}
      <h4>Next actions</h4>
      <ol>{data.nextActions.map((a) => <li key={a}>{a}</li>)}</ol>
      {data.history.length ? (
        <>
          <h4>History</h4>
          <ul className="mdisc-muted">{data.history.map((h) => <li key={h.at}>{new Date(h.at).toLocaleDateString()} · {h.overall.toFixed(1)} · Level {h.level}</li>)}</ul>
        </>
      ) : null}
    </div>
  );
}
