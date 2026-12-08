import type { Question, QuestionSummary } from "@matrix-os/contracts/discovery";

/** One question's aggregate (scale histogram and mean, number mean and total, option counts). */
export function SummaryRow({ summary, question }: { summary: QuestionSummary; question: Question | undefined }) {
  const title = question?.prompt ?? summary.questionId;
  let body: React.ReactNode;
  if (summary.answered === 0) body = <span className="mdisc-muted">No answers yet</span>;
  else if (summary.kind === "scale") body = <span>{summary.histogram.map((n, i) => `${i + 1}: ${n}`).join(" · ")} · mean {summary.mean}</span>;
  else if (summary.kind === "number") body = <span>mean {summary.mean} · total {summary.total}{question?.type === "number" && question.unit ? ` ${question.unit}` : ""}</span>;
  else if (summary.kind === "choice") body = <span>{Object.entries(summary.counts).map(([o, n]) => `${o}: ${n}`).join(" · ")}{summary.other ? ` · Other: ${summary.other}` : ""}</span>;
  else body = <span className="mdisc-muted">{summary.answered} written {summary.answered === 1 ? "answer" : "answers"} (shown only in the CSV, by role)</span>;
  return <li><strong>{title}</strong><div>{body}</div><span className="mdisc-muted mdisc-small">{summary.answered} answered</span></li>;
}
