"use client";

import { useState } from "react";
import { AlertCircle, ArrowUp, CircleHelp } from "lucide-react";
import { FACTORY_LIMITS, utf8Bytes, type FactoryEmployee, type FactoryQuestion, type FactoryThreadMessage } from "@matrix-os/contracts/factory/client";
import { Button } from "../Button.js";
import { Input } from "../Input.js";
import { CHANNEL_LABEL, authorLabel } from "./model.js";
import { EmployeeAvatar } from "./primitives.js";

/** What each slash command does, for the hints under the message box. */
export const COMMAND_HINTS: Readonly<Record<string, string>> = {
  stop: "Stop the run and close it",
  pause: "Pause after the current step",
  resume: "Continue a paused run",
  retry: "Run the current stage again",
  status: "Ask where the run is",
  approve: "Approve the open question",
};

export function ThreadMessages({ messages, employees, empty }: {
  messages: readonly FactoryThreadMessage[]; employees: readonly FactoryEmployee[]; empty: string;
}) {
  if (messages.length === 0) return <p className="ct-muted" style={{ fontSize: 13 }}>{empty}</p>;
  return <ol className="ct-thread" aria-label="Thread">
    {messages.map((message) => {
      const author = authorLabel(message, employees);
      return <li key={message.id} className="ct-msg">
        <EmployeeAvatar name={author} size={28} />
        <span className="ct-section" style={{ gap: 2, minWidth: 0 }}>
          <span className="ct-msg__head">
            <span className="ct-msg__author">{author}</span>
            <span>{CHANNEL_LABEL[message.channel]}</span>
            {!message.member ? <span>· not a project member</span> : null}
          </span>
          <span className="ct-msg__body">{message.body}</span>
        </span>
      </li>;
    })}
  </ol>;
}

export function MessageBox({ label, sending, error, onSend, commands, onCommand }: {
  label: string;
  sending: boolean;
  error: string | null;
  onSend(body: string): Promise<boolean>;
  /** Slash commands shown as one-click buttons and as hints while typing `/`. */
  commands?: readonly string[];
  onCommand?(command: string): void;
}) {
  const [draft, setDraft] = useState("");
  const [highlight, setHighlight] = useState(0);
  const trimmed = draft.trim();
  // The contract caps the trimmed body in UTF-8 bytes; the box refuses more before sending.
  const tooLong = utf8Bytes(trimmed) > FACTORY_LIMITS.messageBytes;
  const typed = /^\/(\w*)$/.exec(draft);
  const hints = typed && commands && onCommand ? commands.filter((command) => command.startsWith(typed[1]!.toLowerCase())) : [];
  const runCommand = (command: string) => {
    onCommand?.(command);
    setDraft("");
  };
  const submit = async () => {
    if (!trimmed || tooLong || sending) return;
    if (await onSend(trimmed)) setDraft((current) => (current.trim() === trimmed ? "" : current));
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (hints.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      setHighlight((value) => (value + (event.key === "ArrowDown" ? 1 : hints.length - 1)) % hints.length);
      return;
    }
    if (hints.length && event.key === "Escape") {
      event.preventDefault();
      setDraft("");
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (hints.length) runCommand(hints[Math.min(highlight, hints.length - 1)]!);
      else void submit();
    }
  };
  return <form className="ct-composer" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
    {hints.length ? <div className="ct-hints" role="listbox" aria-label="Commands">
      {hints.map((command, index) => <button key={command} type="button" role="option" aria-selected={index === Math.min(highlight, hints.length - 1)}
        className="ct-hint" onMouseDown={(event) => event.preventDefault()} onClick={() => runCommand(command)}>
        <span className="ct-mono">/{command}</span><span className="ct-quiet">{COMMAND_HINTS[command] ?? ""}</span>
      </button>)}
    </div> : null}
    <textarea aria-label={label} placeholder={`${label}, or type / for commands`} value={draft} rows={2}
      onChange={(event) => { setDraft(event.target.value); setHighlight(0); }} onKeyDown={onKeyDown} />
    <div className="ct-composer__bar">
      {commands && onCommand ? commands.map((command) => <button key={command} type="button" className="ct-slash" title={COMMAND_HINTS[command]}
        onClick={() => onCommand(command)}>/{command}</button>) : null}
      {tooLong ? <span role="alert" className="ct-error"><AlertCircle size={13} aria-hidden />That message is too large.</span> : null}
      {error ? <span role="alert" className="ct-error"><AlertCircle size={13} aria-hidden />{error}</span> : null}
      <Button type="submit" size="icon" aria-label="Send" disabled={!trimmed || tooLong || sending || hints.length > 0}
        style={{ borderRadius: 999, width: 32, height: 32 }}><ArrowUp size={16} aria-hidden /></Button>
    </div>
  </form>;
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
  return <fieldset aria-label={question.prompt} className="ct-question">
    <legend className="sr-only">{question.prompt}</legend>
    <p className="ct-question__prompt"><CircleHelp size={18} aria-hidden style={{ color: "var(--ct-warning-text)" }} />{question.prompt}</p>
    {question.kind === "approve"
      ? <div className="ct-question__row"><Button disabled={busy} onClick={() => void answer("approve")}>Approve</Button></div>
      : <>
        {question.options.length ? <div className="ct-question__row">
          {question.options.map((option) => <Button key={option} variant="secondary" disabled={busy} onClick={() => void answer(option)}>{option}</Button>)}
        </div> : null}
        <form className="ct-question__row" onSubmit={(event) => { event.preventDefault(); void answer(text); }}>
          <Input aria-label="Answer" value={text} maxLength={4096} style={{ minWidth: 160 }} className="flex-1" onChange={(event) => setText(event.target.value)} />
          <Button type="submit" disabled={busy || !text.trim()}>Answer</Button>
        </form>
      </>}
  </fieldset>;
}
