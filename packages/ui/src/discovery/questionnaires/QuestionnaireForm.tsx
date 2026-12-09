import { isDesktopOnly, QUESTIONNAIRE_LIMITS, type AnswerValue, type Question } from "@matrix-os/contracts/discovery";

export interface FormQuestionnaire {
  title: string;
  intro: string;
  questions: readonly Question[];
}

/**
 * 78.10: one form for preview and respondents (R15). In preview nothing is saved.
 * Desktop-only types (voice, recording, process, tools) take a typed answer on web and phones.
 */
export function QuestionnaireForm({ questionnaire, answers, preview, desktopCapable = false, submitted = false, busy = false, onAnswer, onSubmit }: {
  questionnaire: FormQuestionnaire;
  answers: Readonly<Record<string, AnswerValue>>;
  preview: boolean;
  desktopCapable?: boolean;
  submitted?: boolean;
  busy?: boolean;
  onAnswer: (questionId: string, answer: AnswerValue | null) => void;
  onSubmit?: () => void;
}) {
  const missing = questionnaire.questions.filter((q) => q.required && !answers[q.id]).length;
  return (
    <div className="mdisc-form">
      {preview ? <p className="mdisc-banner" role="status">Preview. This is what people see. Nothing you enter is saved.</p> : null}
      <h2>{questionnaire.title || "Untitled questionnaire"}</h2>
      {questionnaire.intro ? <p className="mdisc-muted">{questionnaire.intro}</p> : null}
      {submitted ? <p className="mdisc-banner" role="status">Sent. Thank you. Your answers count toward the programme without your name.</p> : null}
      <ol className="mdisc-form-questions">
        {questionnaire.questions.map((q) => (
          <li key={q.id} className="mdisc-card">
            <fieldset disabled={submitted}>
              <legend><strong>{q.prompt}</strong>{q.required ? <span className="mdisc-muted"> · required</span> : null}</legend>
              {q.help ? <p className="mdisc-muted">{q.help}</p> : null}
              <QuestionInput question={q} answer={answers[q.id]} desktopCapable={desktopCapable} onAnswer={(a) => onAnswer(q.id, a)} />
            </fieldset>
          </li>
        ))}
      </ol>
      {onSubmit && !submitted ? (
        <div className="mdisc-review-actions">
          <span className="mdisc-muted">{missing ? `${missing} required ${missing === 1 ? "question" : "questions"} left` : "Answers save as you go."}</span>
          <button type="button" className="mdisc-button mdisc-button-dark mdisc-push" disabled={preview || busy || missing > 0} onClick={onSubmit}>Send answers</button>
        </div>
      ) : null}
    </div>
  );
}

function QuestionInput({ question, answer, desktopCapable, onAnswer }: { question: Question; answer: AnswerValue | undefined; desktopCapable: boolean; onAnswer: (answer: AnswerValue | null) => void }) {
  switch (question.type) {
    case "single":
    case "multi":
      return <ChoiceInput question={question} answer={answer} onAnswer={onAnswer} />;
    case "scale":
      return <ScaleInput question={question} answer={answer} onAnswer={onAnswer} />;
    case "number":
      return <NumberInput question={question} answer={answer} onAnswer={onAnswer} />;
    default:
      return <TextAnswer question={question} answer={answer} desktopCapable={desktopCapable} onAnswer={onAnswer} />;
  }
}

function TextAnswer({ question, answer, desktopCapable, onAnswer }: { question: Question; answer: AnswerValue | undefined; desktopCapable: boolean; onAnswer: (answer: AnswerValue | null) => void }) {
  const text = answer?.kind === "text" ? answer.text : "";
  const setText = (value: string) => onAnswer(value.trim() ? { kind: "text", text: value.slice(0, QUESTIONNAIRE_LIMITS.answerTextMax) } : null);
  if (question.type === "short") return <input aria-label={question.prompt} value={text} maxLength={500} placeholder={question.placeholder} onChange={(e) => setText(e.target.value)} />;
  const placeholder = question.type === "long" ? question.placeholder : undefined;
  return (
    <>
      {isDesktopOnly(question.type) && !desktopCapable ? <p className="mdisc-muted">On Matrix Desktop you can answer this by recording. Here, type your answer.</p> : null}
      <textarea aria-label={question.prompt} rows={4} value={text} maxLength={QUESTIONNAIRE_LIMITS.answerTextMax} placeholder={placeholder} onChange={(e) => setText(e.target.value)} />
    </>
  );
}

function ScaleInput({ question, answer, onAnswer }: { question: Extract<Question, { type: "scale" }>; answer: AnswerValue | undefined; onAnswer: (answer: AnswerValue | null) => void }) {
  const value = answer?.kind === "scale" ? answer.value : null;
  return (
    <div className="mdisc-scale" role="radiogroup" aria-label={question.prompt}>
      {question.minLabel ? <span className="mdisc-muted">{question.minLabel}</span> : null}
      {[1, 2, 3, 4, 5].map((n) => <button key={n} type="button" role="radio" aria-checked={value === n} className="mdisc-chip-toggle" onClick={() => onAnswer(value === n ? null : { kind: "scale", value: n })}>{n}</button>)}
      {question.maxLabel ? <span className="mdisc-muted">{question.maxLabel}</span> : null}
    </div>
  );
}

function NumberInput({ question, answer, onAnswer }: { question: Extract<Question, { type: "number" }>; answer: AnswerValue | undefined; onAnswer: (answer: AnswerValue | null) => void }) {
  const value = answer?.kind === "number" ? String(answer.value) : "";
  return (
    <span className="mdisc-inline-add">
      <input type="number" inputMode="decimal" aria-label={question.prompt} value={value} onChange={(e) => onAnswer(e.target.value === "" || !Number.isFinite(Number(e.target.value)) ? null : { kind: "number", value: Number(e.target.value) })} />
      {question.unit ? <span className="mdisc-muted">{question.unit}</span> : null}
    </span>
  );
}

function ChoiceInput({ question, answer, onAnswer }: { question: Extract<Question, { type: "single" | "multi" }>; answer: AnswerValue | undefined; onAnswer: (answer: AnswerValue | null) => void }) {
  const selected = answer?.kind === "choice" ? answer.selected : [];
  const chosen = new Set(selected);
  const other = answer?.kind === "choice" ? answer.other ?? "" : "";
  const single = question.type === "single";
  const emit = (nextSelected: string[], nextOther: string) => {
    const trimmed = nextOther.trim();
    onAnswer(nextSelected.length || trimmed ? { kind: "choice", selected: nextSelected, ...(trimmed ? { other: trimmed.slice(0, 200) } : {}) } : null);
  };
  return (
    <div className="mdisc-choices">
      {question.options.map((option) => {
        const on = chosen.has(option);
        return (
          <label key={option} className="mdisc-choice">
            <input type={single ? "radio" : "checkbox"} name={question.id} checked={on} onChange={() => emit(single ? (on ? [] : [option]) : on ? selected.filter((s) => s !== option) : [...selected, option], single ? "" : other)} />
            {option}
          </label>
        );
      })}
      {question.allowOther ? (
        <label className="mdisc-choice">
          <span>Other</span>
          <input aria-label={`${question.prompt}: other`} value={other} maxLength={200} onChange={(e) => emit(single ? [] : selected, e.target.value)} />
        </label>
      ) : null}
    </div>
  );
}
