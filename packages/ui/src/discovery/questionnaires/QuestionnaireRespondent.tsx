import { useCallback, useEffect, useState } from "react";
import type { AnswerValue, MyQuestionnaire } from "@matrix-os/contracts/discovery";
import { DiscoveryClientError } from "../client/discovery-client.js";
import { QuestionnaireForm } from "./QuestionnaireForm.js";
import { useKeyedAutosave } from "./use-autosave.js";

export interface QuestionnaireTransport {
  mine(signal?: AbortSignal): Promise<MyQuestionnaire>;
  saveAnswer(questionId: string, answer: AnswerValue | null): Promise<void>;
  submit(): Promise<void>;
}

/** A respondent filling in a questionnaire; answers autosave, and Send answers shares them. */
export function QuestionnaireRespondent({ transport, desktopCapable = false }: { transport: QuestionnaireTransport; desktopCapable?: boolean }) {
  const [mine, setMine] = useState<MyQuestionnaire | null>(null);
  const [answers, setAnswers] = useState<Record<string, AnswerValue>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = useCallback((questionId: string, answer: AnswerValue | null) => transport.saveAnswer(questionId, answer), [transport]);
  const autosave = useKeyedAutosave(save);

  useEffect(() => {
    const controller = new AbortController();
    transport.mine(controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setMine(result);
      setAnswers(result.answers);
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
    });
    return () => controller.abort();
  }, [transport]);

  if (!mine) return error ? <p className="mdisc-error" role="alert">{error}</p> : null;
  const onAnswer = (questionId: string, answer: AnswerValue | null) => {
    setAnswers((current) => {
      const next = { ...current };
      if (answer) next[questionId] = answer;
      else delete next[questionId];
      return next;
    });
    autosave.queue(questionId, answer);
  };
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      if (!(await autosave.flush())) throw new DiscoveryClientError("server_error", 0);
      await transport.submit();
      setMine({ ...mine, submitted: true });
    } catch (cause: unknown) {
      setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {autosave.failed ? <p className="mdisc-error" role="alert">Some answers are not saved yet. They stay here; we will try again when you change them or send.</p> : null}
      {error ? <p className="mdisc-error" role="alert">{error}</p> : null}
      <QuestionnaireForm questionnaire={mine.questionnaire} answers={answers} preview={false} desktopCapable={desktopCapable} submitted={mine.submitted} busy={busy || autosave.saving} onAnswer={onAnswer} onSubmit={() => void submit()} />
    </>
  );
}
