"use client";

import { useState } from "react";
import { FACTORY_LIMITS, utf8Bytes, type FactoryEmployee, type FactoryQuestion, type FactoryThreadMessage } from "@matrix-os/contracts/factory/client";
import { Button } from "../Button.js";
import { Input } from "../Input.js";
import { CHANNEL_LABEL, authorLabel } from "./model.js";
import { fieldClass, focusRing, panelStyle, secondaryButtonClass, tone } from "./style.js";

export function ThreadMessages({ messages, employees, empty }: {
  messages: readonly FactoryThreadMessage[]; employees: readonly FactoryEmployee[]; empty: string;
}) {
  if (messages.length === 0) return <p className="px-1 py-3 text-[12.5px]" style={tone.muted}>{empty}</p>;
  return <ol className="flex flex-col gap-2" aria-label="Thread">
    {messages.map((message) => <li key={message.id} className="flex flex-col gap-0.5">
      <span className="flex items-center gap-1.5 text-[11.5px]" style={tone.muted}>
        <span className="font-semibold" style={tone.secondary}>{authorLabel(message, employees)}</span>
        <span>{CHANNEL_LABEL[message.channel]}</span>
        {!message.member ? <span>· not a project member</span> : null}
      </span>
      <span className="whitespace-pre-wrap break-words text-[13px]" style={tone.primary}>{message.body}</span>
    </li>)}
  </ol>;
}

export function MessageBox({ label, sending, error, onSend, commands, onCommand }: {
  label: string;
  sending: boolean;
  error: string | null;
  onSend(body: string): Promise<boolean>;
  /** Slash commands shown as one-click buttons (they also work typed). */
  commands?: readonly string[];
  onCommand?(command: string): void;
}) {
  const [draft, setDraft] = useState("");
  const trimmed = draft.trim();
  // The contract caps the trimmed body in UTF-8 bytes; the box refuses more before sending.
  const tooLong = utf8Bytes(trimmed) > FACTORY_LIMITS.messageBytes;
  const submit = async () => {
    if (!trimmed || tooLong || sending) return;
    if (await onSend(trimmed)) setDraft((current) => (current.trim() === trimmed ? "" : current));
  };
  return <div className="flex flex-col gap-1.5">
    <form className="flex items-end gap-2" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <textarea aria-label={label} placeholder={`${label}…`} value={draft} rows={2} className={`${fieldClass} resize-none`} style={tone.border}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void submit(); } }} />
      <Button type="submit" size="sm" disabled={!trimmed || tooLong || sending}>Send</Button>
    </form>
    <div className="flex flex-wrap items-center gap-1.5">
      {commands && onCommand ? commands.map((command) => <button key={command} type="button" className={`rounded-md px-1.5 py-0.5 text-[11.5px] hover:bg-[var(--bg-hover)] ${focusRing}`}
        style={tone.secondary} onClick={() => onCommand(command)}>/{command}</button>) : null}
      {tooLong ? <span role="alert" className="text-[11.5px]" style={tone.secondary}>That message is too large.</span> : null}
      {error ? <span role="alert" className="text-[11.5px]" style={tone.secondary}>{error}</span> : null}
    </div>
  </div>;
}

/** An open question blocking a stage. The first member answer wins, in any channel. */
export function QuestionCard({ question, onAnswer }: { question: FactoryQuestion; onAnswer(answer: string): Promise<void> }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const answer = async (value: string) => {
    if (busy || !value.trim()) return;
    setBusy(true);
    try {
      await onAnswer(value.trim());
    } finally {
      setBusy(false);
    }
  };
  return <fieldset aria-label={question.prompt} className="flex flex-col gap-2 rounded-xl border px-3 py-2.5" style={panelStyle}>
    <legend className="sr-only">{question.prompt}</legend>
    <p className="text-[13px] font-medium" style={tone.primary}>{question.prompt}</p>
    {question.kind === "approve"
      ? <div className="flex gap-2"><Button size="sm" disabled={busy} onClick={() => void answer("approve")}>Approve</Button></div>
      : <>
        {question.options.length ? <div className="flex flex-wrap gap-1.5">
          {question.options.map((option) => <button key={option} type="button" disabled={busy} className={secondaryButtonClass}
            onClick={() => void answer(option)}>{option}</button>)}
        </div> : null}
        <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); void answer(text); }}>
          <Input aria-label="Answer" value={text} maxLength={4096} className="flex-1" onChange={(event) => setText(event.target.value)} />
          <Button type="submit" size="sm" disabled={busy || !text.trim()}>Answer</Button>
        </form>
      </>}
  </fieldset>;
}
