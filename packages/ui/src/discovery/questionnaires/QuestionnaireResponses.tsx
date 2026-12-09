import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import type { Question, QuestionnaireResponses as Responses, QuestionSummary } from "@matrix-os/contracts/discovery";
import { DiscoveryClientError, type DiscoveryClient } from "../client/discovery-client.js";
import { EmptyTile } from "../empty/EmptyTiles.js";
import { occurrenceKeys } from "../interviews/draft-editing.js";

/** 78.11: who answered (labels, progress) and aggregates; never one person's answers. */
export function QuestionnaireResponses({ client, programmeId, questionnaireId, questions }: { client: DiscoveryClient; programmeId: string; questionnaireId: string; questions: readonly Question[] }) {
  const [data, setData] = useState<Responses | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    client.questionnaires.responses(programmeId, questionnaireId, controller.signal).then(setData).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
    });
    return () => controller.abort();
  }, [client, programmeId, questionnaireId]);
  if (error) return <p className="mdisc-error" role="alert">{error}</p>;
  if (!data) return null;
  if (!data.people.length) return <div className="mdisc-tile-wrap"><EmptyTile kind="responses" /></div>;
  const byId = new Map(questions.map((q) => [q.id, q]));
  const open = data.people.filter((p) => p.status === "open").length;
  const keys = occurrenceKeys(data.people.map((p) => `${p.label}|${p.status}|${p.answered}`));
  return (
    <div className="mdisc-results">
      <header className="mdisc-card-head">
        <h3>Responses</h3>
        <span className="mdisc-muted">{data.done} done · {open} open</span>
        <a className="mdisc-button mdisc-push" href={client.questionnaires.csvUrl(programmeId, questionnaireId)} download><Download size={14} aria-hidden="true" /> Export CSV</a>
      </header>
      <div className="mdisc-row">
        <section className="mdisc-card">
          <h3>Summaries</h3>
          {data.done === 0 ? <p className="mdisc-muted">Summaries appear when the first person sends their answers.</p> : (
            <ul className="mdisc-summaries">{data.summaries.map((s) => <SummaryRow key={s.questionId} summary={s} question={byId.get(s.questionId)} />)}</ul>
          )}
        </section>
        <section className="mdisc-card">
          <h3>People</h3>
          <ul className="mdisc-invitations">
            {data.people.map((p, i) => (
              <li key={keys[i]}>
                <strong>{p.label}</strong>
                <span className="mdisc-muted">{p.answered} of {p.total} answered</span>
                <span className={`mdisc-pill ${p.status === "done" ? "mdisc-pill-success" : "mdisc-pill-warning"}`}>{p.status === "done" ? "Done" : "Open"}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}

function SummaryRow({ summary, question }: { summary: QuestionSummary; question: Question | undefined }) {
  const title = question?.prompt ?? summary.questionId;
  let body: React.ReactNode;
  if (summary.answered === 0) body = <span className="mdisc-muted">No answers yet</span>;
  else if (summary.kind === "scale") body = <span>{summary.histogram.map((n, i) => `${i + 1}: ${n}`).join(" · ")} · mean {summary.mean}</span>;
  else if (summary.kind === "number") body = <span>mean {summary.mean} · total {summary.total}{question?.type === "number" && question.unit ? ` ${question.unit}` : ""}</span>;
  else if (summary.kind === "choice") body = <span>{Object.entries(summary.counts).map(([o, n]) => `${o}: ${n}`).join(" · ")}{summary.other ? ` · Other: ${summary.other}` : ""}</span>;
  else body = <span className="mdisc-muted">{summary.answered} written {summary.answered === 1 ? "answer" : "answers"} (shown only in the CSV, by role)</span>;
  return <li><strong>{title}</strong><div>{body}</div><span className="mdisc-muted mdisc-small">{summary.answered} answered</span></li>;
}
