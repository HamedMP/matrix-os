import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import type { Question, QuestionnaireResponses as Responses } from "@matrix-os/contracts/discovery";
import { DiscoveryClientError, type DiscoveryClient } from "../client/discovery-client.js";
import { QuestionnaireBreakdown } from "./QuestionnaireBreakdown.js";
import { QuestionnairePeople } from "./QuestionnairePeople.js";
import { SummaryRow } from "./SummaryRow.js";

/** 78.11: who is invited and how far they got, aggregates and breakdowns; never one person's answers. */
export function QuestionnaireResponses({ client, programmeId, questionnaireId, questions, teams }: { client: DiscoveryClient; programmeId: string; questionnaireId: string; questions: readonly Question[]; teams: readonly string[] }) {
  const [data, setData] = useState<Responses | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    client.questionnaires.responses(programmeId, questionnaireId, controller.signal).then(setData).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
    });
    return () => controller.abort();
  }, [client, programmeId, questionnaireId, version]);
  if (error) return <p className="mdisc-error" role="alert">{error}</p>;
  if (!data) return null;
  const byId = new Map(questions.map((q) => [q.id, q]));
  const open = data.people.filter((p) => p.status === "open").length;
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
        <QuestionnairePeople client={client} programmeId={programmeId} questionnaireId={questionnaireId} teams={teams} changed={() => setVersion((v) => v + 1)} />
      </div>
      {data.done > 0 ? <QuestionnaireBreakdown client={client} programmeId={programmeId} questionnaireId={questionnaireId} questions={questions} /> : null}
    </div>
  );
}

