import { useEffect, useState } from "react";
import { NOT_SURE, type Readiness, type ReadinessAnswer, type ReadinessQuestion } from "@matrix-os/contracts/discovery";
import { DiscoveryClientError, type DiscoveryClient } from "../client/discovery-client.js";

function QuestionField({ question, answer, onChange }: { question: ReadinessQuestion; answer: ReadinessAnswer | undefined; onChange: (next: ReadinessAnswer | undefined) => void }) {
  const picked = Array.isArray(answer) ? answer : [];
  const pickedSet = new Set(picked);
  const toggle = (value: string) => {
    if (question.type === "single") return onChange([value]);
    const next = picked.includes(value) ? picked.filter((v) => v !== value) : [...picked, value];
    onChange(next.length ? next : undefined);
  };
  return (
    <fieldset className="mdisc-card">
      <legend>{question.question}</legend>
      {question.options.map((o) => (
        <label key={o.value} className="mdisc-row-inline">
          <input type={question.type === "single" ? "radio" : "checkbox"} name={question.id} checked={pickedSet.has(o.value)} onChange={() => toggle(o.value)} />
          {o.label}
        </label>
      ))}
      <label className="mdisc-row-inline mdisc-muted">
        <input type={question.type === "single" ? "radio" : "checkbox"} name={question.id} checked={answer === NOT_SURE} onChange={() => onChange(answer === NOT_SURE ? undefined : NOT_SURE)} />
        Not sure · Tully will ask the team
      </label>
    </fieldset>
  );
}

/** 78.21 Readiness: 12 questions, save and finish later; "Not sure" becomes an optional interview topic. */
export function ReadinessForm({ client, programmeId, onFinished }: { client: DiscoveryClient; programmeId: string; onFinished: () => void }) {
  const [readiness, setReadiness] = useState<Readiness | null>(null);
  const [answers, setAnswers] = useState<Record<string, ReadinessAnswer>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    client.adoption.readiness(programmeId, controller.signal).then((next) => {
      if (controller.signal.aborted) return;
      setReadiness(next);
      setAnswers(next.answers);
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setMessage(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
    });
    return () => controller.abort();
  }, [client, programmeId]);

  if (!readiness) return message ? <p className="mdisc-error" role="alert">{message}</p> : null;
  const answered = readiness.questions.filter((q) => answers[q.id]).length;

  const save = async (finish: boolean) => {
    setBusy(true);
    try {
      const saved = await client.adoption.saveReadiness(programmeId, readiness.revision, answers, finish);
      setReadiness(saved);
      setAnswers(saved.answers);
      setMessage(finish ? "Readiness finished. Maturity is updated." : "Saved. You can finish later.");
      if (finish) onFinished();
    } catch (cause: unknown) {
      setMessage(cause instanceof DiscoveryClientError && cause.code === "revision_conflict" ? "Someone else saved readiness at the same time. Reload to see their answers." : cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const setAnswer = (id: string, next: ReadinessAnswer | undefined) => setAnswers((current) => {
    const copy = { ...current };
    if (next) copy[id] = next;
    else delete copy[id];
    return copy;
  });

  return (
    <div className="mdisc-results">
      <header className="mdisc-card-head">
        <h3>Readiness</h3>
        <span className="mdisc-muted">{answered} of {readiness.questions.length} answered{readiness.finishedAt ? " · finished" : ""}</span>
      </header>
      {readiness.questions.map((q) => <QuestionField key={q.id} question={q} answer={answers[q.id]} onChange={(next) => setAnswer(q.id, next)} />)}
      {message ? <p className="mdisc-muted" role="status">{message}</p> : null}
      <div className="mdisc-inline-add">
        <button type="button" className="mdisc-button" disabled={busy} onClick={() => void save(false)}>Save and finish later</button>
        <button type="button" className="mdisc-button mdisc-primary" disabled={busy || answered === 0} onClick={() => void save(true)}>Finish</button>
      </div>
    </div>
  );
}
