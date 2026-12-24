import { useState } from "react";
import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { INTERVIEW_LANGUAGE_LABELS, INTERVIEW_LANGUAGES, INTERVIEW_LIMITS, type InterviewDraft, type Topic } from "@matrix-os/contracts/discovery";
import { addGoal, addTopic, moveItem, occurrenceKeys } from "./draft-editing.js";

export type DraftUpdate = (update: (draft: InterviewDraft) => InterviewDraft) => void;

const STYLES = [{ id: "structured", label: "Structured" }, { id: "hybrid", label: "Hybrid" }, { id: "chatty", label: "Chatty" }] as const;
const LENGTHS = [5, 10, 15, 20, 25, 30] as const;

export function BasicsCard({ draft, update }: { draft: InterviewDraft; update: DraftUpdate }) {
  return (
    <section className="mdisc-card">
      <h3>Basics</h3>
      <div className="mdisc-two">
        <label className="mdisc-field"><span>Title</span><input value={draft.title} maxLength={INTERVIEW_LIMITS.titleMax} placeholder="How we pay suppliers" onChange={(e) => { const title = e.target.value; update((d) => ({ ...d, title })); }} /></label>
        <label className="mdisc-field"><span>Purpose</span><input value={draft.purpose} maxLength={INTERVIEW_LIMITS.purposeMax} placeholder="From invoice received to invoice paid" onChange={(e) => { const purpose = e.target.value; update((d) => ({ ...d, purpose })); }} /></label>
      </div>
    </section>
  );
}

export function GoalsCard({ goals, update }: { goals: readonly string[]; update: DraftUpdate }) {
  const [text, setText] = useState("");
  const keys = occurrenceKeys(goals);
  const setGoals = (next: string[]) => update((d) => ({ ...d, goals: next }));
  return (
    <section className="mdisc-card">
      <h3>Goals <span className="mdisc-muted">what should we learn?</span></h3>
      <ol className="mdisc-list">
        {goals.map((goal, index) => (
          <li key={keys[index]} className="mdisc-list-row">
            <span className="mdisc-muted">{index + 1}</span>
            <span className="mdisc-grow">{goal}</span>
            <button type="button" className="mdisc-icon" aria-label="Move up" disabled={index === 0} onClick={() => setGoals(moveItem(goals, index, index - 1))}><ArrowUp size={14} /></button>
            <button type="button" className="mdisc-icon" aria-label="Move down" disabled={index === goals.length - 1} onClick={() => setGoals(moveItem(goals, index, index + 1))}><ArrowDown size={14} /></button>
            <button type="button" className="mdisc-icon" aria-label="Remove goal" onClick={() => setGoals(goals.filter((_, i) => i !== index))}><X size={14} /></button>
          </li>
        ))}
      </ol>
      {goals.length < INTERVIEW_LIMITS.goalsMax ? (
        <form className="mdisc-inline-add" onSubmit={(e) => { e.preventDefault(); update((d) => addGoal(d, text)); setText(""); }}>
          <input aria-label="New goal" value={text} maxLength={INTERVIEW_LIMITS.goalMax} placeholder="Map every step from invoice received to paid" onChange={(e) => setText(e.target.value)} />
          <button type="submit" className="mdisc-button" disabled={!text.trim()}><Plus size={14} aria-hidden="true" /> Add goal</button>
        </form>
      ) : null}
    </section>
  );
}

export function AudienceCard({ teams, audience, update }: { teams: readonly string[]; audience: InterviewDraft["audience"]; update: DraftUpdate }) {
  const selected = new Set(audience.teams);
  const toggle = (team: string) => update((d) => ({ ...d, audience: { ...d.audience, teams: selected.has(team) ? d.audience.teams.filter((t) => t !== team) : [...d.audience.teams, team] } }));
  return (
    <section className="mdisc-card">
      <h3>Audience <span className="mdisc-muted">who takes part</span></h3>
      <div className="mdisc-chips" role="group" aria-label="Teams">
        {teams.map((team) => <button key={team} type="button" className="mdisc-chip-toggle" aria-pressed={selected.has(team)} onClick={() => toggle(team)}>{team}</button>)}
      </div>
      <label className="mdisc-switch-row">
        <span><strong>Also allow a public link</strong><small className="mdisc-muted">For contractors and people without a Matrix account. They verify with an email code.</small></span>
        <input type="checkbox" role="switch" checked={audience.publicLink} onChange={(e) => { const publicLink = e.target.checked; update((d) => ({ ...d, audience: { ...d.audience, publicLink } })); }} />
      </label>
    </section>
  );
}

export function TopicsCard({ topics, update }: { topics: readonly Topic[]; update: DraftUpdate }) {
  const [text, setText] = useState("");
  const patch = (id: string, change: Partial<Topic>) => update((d) => ({ ...d, topics: d.topics.map((t) => (t.id === id ? { ...t, ...change } : t)) }));
  return (
    <section className="mdisc-card">
      <h3>Topics <span className="mdisc-muted">Tully covers required topics first</span></h3>
      <ul className="mdisc-list">
        {topics.map((topic, index) => (
          <li key={topic.id} className="mdisc-topic">
            <input aria-label={`Topic ${index + 1}`} value={topic.title} maxLength={INTERVIEW_LIMITS.topicTitleMax} onChange={(e) => patch(topic.id, { title: e.target.value })} />
            <span className="mdisc-muted">{topic.questions.length} {topic.questions.length === 1 ? "question" : "questions"}</span>
            <button type="button" className={`mdisc-pill ${topic.required ? "mdisc-pill-success" : "mdisc-pill-neutral"}`} aria-pressed={topic.required} onClick={() => patch(topic.id, { required: !topic.required })}>{topic.required ? "Required" : "Optional"}</button>
            <button type="button" className="mdisc-icon" aria-label="Remove topic" onClick={() => update((d) => ({ ...d, topics: d.topics.filter((t) => t.id !== topic.id) }))}><X size={14} /></button>
            <QuestionsEditor questions={topic.questions} onChange={(questions) => patch(topic.id, { questions })} />
          </li>
        ))}
      </ul>
      {topics.length < INTERVIEW_LIMITS.topicsMax ? (
        <form className="mdisc-inline-add" onSubmit={(e) => { e.preventDefault(); update((d) => addTopic(d, text)); setText(""); }}>
          <input aria-label="New topic" value={text} maxLength={INTERVIEW_LIMITS.topicTitleMax} placeholder="Receiving invoices" onChange={(e) => setText(e.target.value)} />
          <button type="submit" className="mdisc-button" disabled={!text.trim()}><Plus size={14} aria-hidden="true" /> Add topic</button>
        </form>
      ) : null}
    </section>
  );
}

function QuestionsEditor({ questions, onChange }: { questions: readonly string[]; onChange: (questions: string[]) => void }) {
  const [text, setText] = useState("");
  const keys = occurrenceKeys(questions);
  return (
    <details className="mdisc-questions">
      <summary>Suggested questions</summary>
      <ul>
        {questions.map((question, index) => (
          <li key={keys[index]}>
            <span>{question}</span>
            <button type="button" className="mdisc-icon" aria-label="Remove question" onClick={() => onChange(questions.filter((_, i) => i !== index))}><X size={12} /></button>
          </li>
        ))}
      </ul>
      {questions.length < INTERVIEW_LIMITS.questionsPerTopicMax ? (
        <form className="mdisc-inline-add" onSubmit={(e) => { e.preventDefault(); if (text.trim()) onChange([...questions, text.trim()]); setText(""); }}>
          <input aria-label="New question" value={text} maxLength={INTERVIEW_LIMITS.questionMax} placeholder="Where does an invoice arrive first?" onChange={(e) => setText(e.target.value)} />
          <button type="submit" className="mdisc-button" disabled={!text.trim()}>Add</button>
        </form>
      ) : null}
    </details>
  );
}

export function InterviewerCard({ interviewer, personas, update }: { interviewer: InterviewDraft["interviewer"]; personas: readonly string[]; update: DraftUpdate }) {
  const set = (change: Partial<InterviewDraft["interviewer"]>) => update((d) => ({ ...d, interviewer: { ...d.interviewer, ...change } }));
  return (
    <section className="mdisc-card">
      <h3>Interviewer for this programme</h3>
      <div className="mdisc-rabbit">
        <span className="mdisc-avatar" aria-hidden="true">{interviewer.name.slice(0, 1) || "T"}</span>
        <span className="mdisc-rabbit-text"><strong>{interviewer.name || "Tully"}</strong><span className="mdisc-muted">Curious, patient, plain words.</span></span>
      </div>
      <label className="mdisc-field"><span>Name</span><input value={interviewer.name} maxLength={40} onChange={(e) => set({ name: e.target.value })} /></label>
      <label className="mdisc-field"><span>Voice</span>
        <select value={interviewer.persona ?? ""} onChange={(e) => set({ persona: e.target.value || null })}>
          {personas.map((persona) => <option key={persona} value={persona}>{persona}</option>)}
        </select>
      </label>
      <div className="mdisc-field"><span>Style</span>
        <div className="mdisc-tabs" role="radiogroup" aria-label="Style">
          {STYLES.map((style) => <button key={style.id} type="button" role="radio" aria-checked={interviewer.style === style.id} onClick={() => set({ style: style.id })}>{style.label}</button>)}
        </div>
      </div>
      <div className="mdisc-two">
        <label className="mdisc-field"><span>Length</span>
          <select value={interviewer.maxMinutes} onChange={(e) => set({ maxMinutes: Number(e.target.value) })}>{LENGTHS.map((m) => <option key={m} value={m}>{m} min</option>)}</select>
        </label>
        <label className="mdisc-field"><span>Language</span>
          <select value={interviewer.language} onChange={(e) => set({ language: e.target.value as InterviewDraft["interviewer"]["language"] })}>
            {INTERVIEW_LANGUAGES.map((code) => <option key={code} value={code}>{INTERVIEW_LANGUAGE_LABELS[code]}</option>)}
          </select>
        </label>
      </div>
    </section>
  );
}

export function PrivacyCard({ keepAudioOnHost, update }: { keepAudioOnHost: boolean; update: DraftUpdate }) {
  return (
    <section className="mdisc-card">
      <h3>Privacy</h3>
      <label className="mdisc-switch-row">
        <span><strong>Employee reviews the transcript</strong><small className="mdisc-muted">Nothing is shared until they confirm it.</small></span>
        <input type="checkbox" role="switch" checked disabled aria-describedby="mdisc-locked" />
      </label>
      <small id="mdisc-locked" className="mdisc-muted">Always on.</small>
      <label className="mdisc-switch-row">
        <span><strong>Keep audio on the company computer</strong><small className="mdisc-muted">Only the reviewed transcript reaches the programme.</small></span>
        <input type="checkbox" role="switch" checked={keepAudioOnHost} onChange={(e) => { const keep = e.target.checked; update((d) => ({ ...d, privacy: { ...d.privacy, keepAudioOnHost: keep } })); }} />
      </label>
    </section>
  );
}
