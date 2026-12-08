import { useEffect, useState } from "react";
import type { Question, QuestionnaireBreakdownSchema } from "@matrix-os/contracts/discovery";
import type { z } from "zod/v4";
import { DiscoveryClientError, type DiscoveryClient } from "../client/discovery-client.js";
import { SummaryRow } from "./SummaryRow.js";

type Breakdown = z.infer<typeof QuestionnaireBreakdownSchema>;

/** R16 breakdown by team or role; groups under 3 respondents are withheld (R12), never shown as small numbers. */
export function QuestionnaireBreakdown({ client, programmeId, questionnaireId, questions }: { client: DiscoveryClient; programmeId: string; questionnaireId: string; questions: readonly Question[] }) {
  const [by, setBy] = useState<"team" | "role">("team");
  const [data, setData] = useState<Breakdown | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    client.questionnaires.breakdown(programmeId, questionnaireId, by, controller.signal)
      .then((next) => { if (!controller.signal.aborted) setData(next); })
      .catch((cause: unknown) => { if (!controller.signal.aborted) setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again."); });
    return () => controller.abort();
  }, [client, programmeId, questionnaireId, by]);

  const byId = new Map(questions.map((q) => [q.id, q]));
  return (
    <section className="mdisc-card" aria-label="Breakdown">
      <header className="mdisc-card-head">
        <h3>Breakdown</h3>
        <div className="mdisc-tabs mdisc-push" role="tablist" aria-label="Break down by">
          <button type="button" role="tab" aria-selected={by === "team"} onClick={() => setBy("team")}>By team</button>
          <button type="button" role="tab" aria-selected={by === "role"} onClick={() => setBy("role")}>By role</button>
        </div>
      </header>
      {error ? <p className="mdisc-error" role="alert">{error}</p> : null}
      {data && data.by === by ? (
        <>
          {data.groups.length === 0 ? <p className="mdisc-muted">No {by} has {data.minGroupSize} or more respondents yet, so nothing is broken down.</p> : null}
          {data.groups.map((group) => (
            <div key={group.label} className="mdisc-breakdown-group">
              <h4>{group.label || "No label"} <span className="mdisc-muted">· {group.respondents} respondents</span></h4>
              <ul className="mdisc-summaries">{group.summaries.map((s) => <SummaryRow key={s.questionId} summary={s} question={byId.get(s.questionId)} />)}</ul>
            </div>
          ))}
          {data.withheldGroups ? <p className="mdisc-muted mdisc-small">{data.withheldGroups} {data.withheldGroups === 1 ? "group is" : "groups are"} not shown: fewer than {data.minGroupSize} people answered, so they could be identified.</p> : null}
        </>
      ) : null}
    </section>
  );
}
