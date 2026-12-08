import { useState } from "react";
import { ArrowDown, ArrowUp, Eye, Plus, X } from "lucide-react";
import {
  PublishableQuestionnaireSchema,
  QUESTION_TYPE_LABELS,
  QUESTIONNAIRE_LIMITS,
  QuestionnaireDraftSchema,
  type AnswerValue,
  type Question,
  type QuestionType,
  type Questionnaire,
  type QuestionnaireDraft,
} from "@matrix-os/contracts/discovery";
import { DiscoveryClientError, type DiscoveryClient } from "../client/discovery-client.js";
import { moveItem } from "../interviews/draft-editing.js";
import { QuestionnaireForm } from "./QuestionnaireForm.js";

const TYPES = Object.keys(QUESTION_TYPE_LABELS) as QuestionType[];

/** Drops empty and repeated options typed in the editor, so the saved draft is what people see. */
export function cleanDraft(draft: QuestionnaireDraft): QuestionnaireDraft {
  return {
    ...draft,
    questions: draft.questions.map((q) => (q.type === "single" || q.type === "multi" ? { ...q, options: [...new Set(q.options.map((o) => o.trim()).filter(Boolean))] } : q)),
  };
}

export function blankQuestion(type: QuestionType, existing: readonly Question[]): Question {
  const used = new Set(existing.map((q) => q.id));
  let n = existing.length + 1;
  while (used.has(`q${n}`)) n += 1;
  const base = { id: `q${n}`, prompt: "New question", required: false };
  if (type === "single" || type === "multi") return { ...base, type, options: ["Option 1", "Option 2"], allowOther: false };
  return { ...base, type } as Question;
}

/** 78.9 builder: questions with types, Required and Allow “Other”; Preview (78.10) makes no writes. */
export function QuestionnaireBuilder({ client, programmeId, questionnaire, onSaved, onClose }: { client: DiscoveryClient; programmeId: string; questionnaire: Questionnaire; onSaved: (q: Questionnaire) => void; onClose: () => void }) {
  const [draft, setDraft] = useState<QuestionnaireDraft>(questionnaire.draft);
  const [saved, setSaved] = useState(questionnaire);
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cleaned = cleanDraft(draft);
  const valid = QuestionnaireDraftSchema.safeParse(cleaned).success;
  const publishable = PublishableQuestionnaireSchema.safeParse(cleaned).success;
  const setQuestion = (id: string, next: Question) => setDraft((d) => ({ ...d, questions: d.questions.map((q) => (q.id === id ? next : q)) }));

  const save = async (status?: "published" | "closed") => {
    setBusy(true);
    setError(null);
    try {
      const next = await client.questionnaires.update(programmeId, saved.id, saved.revision, cleaned, status);
      setSaved(next);
      onSaved(next);
    } catch (cause: unknown) {
      if (cause instanceof DiscoveryClientError && cause.code === "revision_conflict") setError("Someone else changed this questionnaire. Your version is still here; reload to see theirs.");
      else setError(cause instanceof DiscoveryClientError ? cause.message : "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mdisc-wizard">
      <header className="mdisc-wizard-head">
        <strong>{draft.title || "New questionnaire"}</strong>
        <span className="mdisc-muted">{saved.status === "published" ? "Published" : "Draft"} · {draft.questions.length} of {QUESTIONNAIRE_LIMITS.questionsMax} questions</span>
        <span className="mdisc-push" />
        <button type="button" className="mdisc-button" onClick={onClose}>Close</button>
        <button type="button" className="mdisc-button" aria-pressed={preview} onClick={() => setPreview((p) => !p)}><Eye size={14} aria-hidden="true" /> {preview ? "Edit" : "Preview"}</button>
        <button type="button" className="mdisc-button" disabled={busy || !valid} onClick={() => void save()}>Save</button>
        {saved.status === "draft" ? <button type="button" className="mdisc-button mdisc-button-dark" disabled={busy || !publishable} onClick={() => void save("published")}>Publish</button> : null}
      </header>
      {error ? <p className="mdisc-error" role="alert">{error}</p> : null}
      {preview ? (
        <PreviewPane draft={draft} />
      ) : (
        <div className="mdisc-wizard-main">
          <section className="mdisc-card">
            <div className="mdisc-two">
              <label className="mdisc-field"><span>Title</span><input value={draft.title} maxLength={QUESTIONNAIRE_LIMITS.titleMax} onChange={(e) => { const title = e.target.value; setDraft((d) => ({ ...d, title })); }} /></label>
              <label className="mdisc-field"><span>Team</span><input value={draft.team} maxLength={60} onChange={(e) => { const team = e.target.value; setDraft((d) => ({ ...d, team })); }} /></label>
            </div>
            <label className="mdisc-field"><span>Introduction</span><textarea rows={2} value={draft.intro} maxLength={QUESTIONNAIRE_LIMITS.introMax} onChange={(e) => { const intro = e.target.value; setDraft((d) => ({ ...d, intro })); }} /></label>
          </section>
          {draft.questions.map((q, index) => (
            <QuestionEditor key={q.id} question={q} index={index} count={draft.questions.length} locked={saved.status === "published"}
              onChange={(next) => setQuestion(q.id, next)}
              onMove={(to) => setDraft((d) => ({ ...d, questions: moveItem(d.questions, index, to) }))}
              onRemove={() => setDraft((d) => ({ ...d, questions: d.questions.filter((x) => x.id !== q.id) }))} />
          ))}
          {draft.questions.length < QUESTIONNAIRE_LIMITS.questionsMax ? (
            <AddQuestion onAdd={(type) => setDraft((d) => ({ ...d, questions: [...d.questions, blankQuestion(type, d.questions)] }))} />
          ) : null}
        </div>
      )}
    </div>
  );
}

function PreviewPane({ draft }: { draft: QuestionnaireDraft }) {
  const [answers, setAnswers] = useState<Record<string, AnswerValue>>({});
  const onAnswer = (id: string, answer: AnswerValue | null) => setAnswers((current) => {
    const next = { ...current };
    if (answer) next[id] = answer;
    else delete next[id];
    return next;
  });
  return <QuestionnaireForm questionnaire={cleanDraft(draft)} answers={answers} preview onAnswer={onAnswer} onSubmit={() => undefined} />;
}

function AddQuestion({ onAdd }: { onAdd: (type: QuestionType) => void }) {
  const [type, setType] = useState<QuestionType>("short");
  return (
    <div className="mdisc-inline-add">
      <select aria-label="Question type" value={type} onChange={(e) => setType(e.target.value as QuestionType)}>{TYPES.map((t) => <option key={t} value={t}>{QUESTION_TYPE_LABELS[t]}</option>)}</select>
      <button type="button" className="mdisc-button" onClick={() => onAdd(type)}><Plus size={14} aria-hidden="true" /> Add question</button>
    </div>
  );
}

function QuestionEditor({ question, index, count, locked, onChange, onMove, onRemove }: { question: Question; index: number; count: number; locked: boolean; onChange: (q: Question) => void; onMove: (to: number) => void; onRemove: () => void }) {
  const choice = question.type === "single" || question.type === "multi" ? question : null;
  return (
    <section className="mdisc-card mdisc-question-editor" aria-label={`Question ${index + 1}`}>
      <div className="mdisc-inline-add">
        <span className="mdisc-muted">{index + 1}</span>
        <input aria-label={`Question ${index + 1} text`} value={question.prompt} maxLength={QUESTIONNAIRE_LIMITS.promptMax} onChange={(e) => onChange({ ...question, prompt: e.target.value })} />
        <span className="mdisc-pill mdisc-pill-neutral">{QUESTION_TYPE_LABELS[question.type]}</span>
        <button type="button" className="mdisc-icon" aria-label="Move up" disabled={index === 0} onClick={() => onMove(index - 1)}><ArrowUp size={14} /></button>
        <button type="button" className="mdisc-icon" aria-label="Move down" disabled={index === count - 1} onClick={() => onMove(index + 1)}><ArrowDown size={14} /></button>
        <button type="button" className="mdisc-icon" aria-label="Remove question" disabled={locked} title={locked ? "Published questions stay, because answers refer to them" : undefined} onClick={onRemove}><X size={14} /></button>
      </div>
      <div className="mdisc-inline-add">
        <label className="mdisc-choice"><input type="checkbox" checked={question.required} onChange={(e) => onChange({ ...question, required: e.target.checked })} /> Required</label>
        {choice ? <label className="mdisc-choice"><input type="checkbox" checked={choice.allowOther} onChange={(e) => onChange({ ...choice, allowOther: e.target.checked })} /> Allow “Other”</label> : null}
      </div>
      {choice ? (
        <label className="mdisc-field"><span>Options, one per line (up to {QUESTIONNAIRE_LIMITS.optionsMax})</span>
          <textarea rows={Math.min(8, choice.options.length + 1)} value={choice.options.join("\n")} onChange={(e) => onChange({ ...choice, options: e.target.value.split("\n").map((o) => o.slice(0, QUESTIONNAIRE_LIMITS.optionMax)).slice(0, QUESTIONNAIRE_LIMITS.optionsMax) })} />
        </label>
      ) : null}
    </section>
  );
}
