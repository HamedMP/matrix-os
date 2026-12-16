"use client";

/**
 * The composer (spec 2797 → Protected core): the owner's way to talk to
 * Matrix, drawn by the host and never by a view. The owner's settings change
 * its look, size, position and resting state; nothing hides it. It collapses
 * to the orb (resting as `orb`, or Escape on an empty field) and opens again
 * with one tap. States follow `design/system/SysComposer`: rest, typing,
 * listening, thinking, asking, attached, with a file, model menu, done,
 * collapsed. A long press on the orb, open or collapsed, enters safe mode.
 */
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { ComposerSettings } from "@matrix-os/contracts/blackboard";
import { ArrowUpStemIcon, FileIcon, MicIcon, SquareIcon, XIcon } from "../../lib/hugeicons";
import { AskCard } from "./AskCard";
import { ComposerStatus } from "./ComposerStatus";
import { ModelMenu } from "./ModelMenu";
import { useLongPress, useSafeMode } from "./SafeMode";
import type { ComposeAsk, ComposerModel, ComposerPhase } from "./types";

const PLACEHOLDER = "Talk to your Matrix";
const MAX_LENGTH = 8000;

export interface ComposerProps {
  settings: ComposerSettings;
  phase: ComposerPhase;
  onSubmit(text: string): void;
  onStop?(): void;
  onDictate?(): void;
  model?: ComposerModel;
  onModelChange?(model: ComposerModel): void;
  /** What the request acts on: the selected block or view. */
  context?: string | null;
  onClearContext?(): void;
  attachment?: { name: string } | null;
  ask?: ComposeAsk | null;
  onAnswer?(questionId: string, answer: string): void;
  onOpenResult?(): void;
  onUndo?(): void;
  /** The field's hint; defaults to "Talk to your Matrix". */
  placeholder?: string;
  /** Drawn under the pill: the empty board's suggestions. */
  below?: ReactNode;
}

function isBusy(phase: ComposerPhase): boolean {
  return phase.kind === "thinking" || phase.kind === "listening";
}

/**
 * The field's own state. Adjusted while rendering, not in an effect: a
 * finished change clears the field, and the keyboard comes back to it once
 * Matrix stops working or the orb is opened. Picking something to change
 * ("Change with Matrix") opens the composer and moves the keyboard to it.
 */
function useComposerField(phase: ComposerPhase, restsAsOrb: boolean, context: string | null | undefined) {
  const [text, setText] = useState("");
  const [collapsed, setCollapsed] = useState(restsAsOrb);
  const [focusField, setFocusField] = useState(false);
  const [seenPhase, setSeenPhase] = useState(phase.kind);
  const [seenContext, setSeenContext] = useState(context ?? null);
  const field = useRef<HTMLInputElement | null>(null);
  if (seenPhase !== phase.kind) {
    setSeenPhase(phase.kind);
    if (phase.kind === "done") setText("");
    if (seenPhase === "thinking" || seenPhase === "listening") setFocusField(true);
  }
  if (seenContext !== (context ?? null)) {
    setSeenContext(context ?? null);
    if (context) setCollapsed(false);
  }
  const focusOnMount = useCallback((node: HTMLInputElement | null) => {
    field.current = node;
    if (node && focusField) node.focus();
  }, [focusField]);
  useEffect(() => {
    if (context) field.current?.focus();
  }, [context]);
  const expand = () => {
    setCollapsed(false);
    setFocusField(true);
  };
  return { text, setText, collapsed, collapse: () => setCollapsed(true), expand, focusOnMount };
}

export function Composer(props: ComposerProps) {
  const { settings, phase, onSubmit, ask, onAnswer, below, placeholder = PLACEHOLDER } = props;
  const { text, setText, collapsed, collapse, expand, focusOnMount } = useComposerField(phase, settings.rest === "orb", props.context);
  const busy = isBusy(phase);
  const enterSafeMode = useSafeMode((state) => state.setActive);
  const { consumed, ...press } = useLongPress(() => enterSafeMode(true));

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const words = text.trim();
    if (words && !busy) onSubmit(words);
  };

  if (collapsed) {
    return (
      <button type="button" className="bb-collapsed" {...press} onClick={() => consumed() || expand()}>
        <span className="bb-orb" aria-hidden />
        {phase.kind === "thinking" ? phase.note : placeholder}
      </button>
    );
  }

  return (
    <>
      {ask && onAnswer ? <AskCard ask={ask} onAnswer={onAnswer} /> : null}
      <ComposerStatus phase={phase} onOpenResult={props.onOpenResult} onUndo={props.onUndo} />
      <form className="bb-form" onSubmit={submit} style={{ display: "contents" }}>
        <div
          className="bb-pill"
          data-busy={busy || undefined}
          data-context={props.context ? "" : undefined}
          data-shape={settings.style?.shape}
          data-size={settings.style?.size}
        >
          <span className="bb-orbslot" aria-hidden data-orb-press="" {...press}>
            <span className="bb-orb" />
            {phase.kind === "thinking" ? <span className="bb-ring" /> : null}
          </span>
          {busy ? <Working phase={phase} /> : (
            <>
              <Chips context={props.context} onClearContext={props.onClearContext} attachment={props.attachment} />
              <input
                ref={focusOnMount}
                className="bb-input"
                aria-label="Tell Matrix what you want"
                value={text}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && text.length === 0) collapse();
                }}
                placeholder={ask ? "or say another" : placeholder}
                maxLength={MAX_LENGTH}
                autoComplete="off"
                enterKeyHint="send"
              />
            </>
          )}
          <Extras phase={phase} onDictate={props.onDictate} model={props.model} onModelChange={props.onModelChange} />
          <SendButton phase={phase} canSend={!busy && text.trim().length > 0} onStop={props.onStop} />
        </div>
      </form>
      {below}
    </>
  );
}

/** Dictation (only when voice input is wired) and the model picker, hidden while Matrix works. */
function Extras({ phase, onDictate, model, onModelChange }: Pick<ComposerProps, "phase" | "onDictate" | "model" | "onModelChange">) {
  return (
    <>
      {onDictate && !isBusy(phase) ? (
        <button type="button" className="bb-icon-button" aria-label="Dictate" onClick={onDictate}>
          <MicIcon size={18} aria-hidden />
        </button>
      ) : null}
      {phase.kind === "thinking" ? null : <ModelMenu model={model ?? "auto"} onModelChange={onModelChange} />}
    </>
  );
}

function Working({ phase }: { phase: ComposerPhase }) {
  return (
    <p role="status" className="bb-working">
      {phase.kind === "listening" ? (
        <>
          <span className="bb-wave" aria-hidden><i /><i /><i /><i /><i /><i /><i /></span>
          listening
        </>
      ) : phase.kind === "thinking" ? phase.note : null}
    </p>
  );
}

function Chips({ context, onClearContext, attachment }: Pick<ComposerProps, "context" | "onClearContext" | "attachment">) {
  return (
    <>
      {attachment ? (
        <span className="bb-chip" data-kind="file">
          <FileIcon size={14} aria-hidden />
          {attachment.name}
        </span>
      ) : null}
      {context ? (
        <span className="bb-chip" data-kind="context">
          {context}
          {onClearContext ? (
            <button type="button" className="bb-chip-clear" aria-label={`Stop acting on ${context}`} onClick={onClearContext}>
              <XIcon size={12} aria-hidden />
            </button>
          ) : null}
        </span>
      ) : null}
    </>
  );
}

function SendButton({ phase, canSend, onStop }: { phase: ComposerPhase; canSend: boolean; onStop?(): void }) {
  if (phase.kind === "thinking" && onStop) {
    return (
      <button type="button" className="bb-send" data-stop="" aria-label="Stop" onClick={onStop}>
        <SquareIcon size={12} aria-hidden />
      </button>
    );
  }
  return (
    <button type="submit" className="bb-send" aria-label={isBusy(phase) ? "Matrix is working" : "Send"} disabled={!canSend}>
      <ArrowUpStemIcon size={18} strokeWidth={2} aria-hidden />
    </button>
  );
}
