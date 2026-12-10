import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { InlineCreateModeId, InlineCreateModes, InlineCreatePlace, InlineCreateResult } from "./inline-create.js";

/** Rows of sidebar pitch the inline row takes: picker, input, hint (Figma 99.2). */
export const INLINE_CREATE_ROWS = 3;

const GENERIC_ERROR = "Couldn't create it. Try again.";

/** Mode errors are app copy; anything empty or long falls back (the mode logs the real error). */
function safeError(error: string): string {
  const text = error.trim();
  return text.length > 0 && text.length <= 160 ? text : GENERIC_ERROR;
}

export interface SidebarInlineCreateProps {
  place: InlineCreatePlace;
  modes: InlineCreateModes;
  initialMode: InlineCreateModeId;
  /** The computer the hint names ("↵ create on Main computer"). */
  computerLabel: string;
  /** Closed: with the result after a successful submit, undefined after Esc or an empty blur. */
  onClose: (result?: Extract<InlineCreateResult, { ok: true }>) => void;
  indent?: number;
  style?: CSSProperties;
}

/**
 * Inline create (Figma 99.2 `3613:967`; contract inline-create.ts): one editable sidebar row under the computer or folder
 * whose "+" opened it. A segmented mode picker (only the host's modes; hidden in git-url mode), the input with its
 * prefix, and "↵ create on <computer> · esc cancel". ↵ validates then submits with an AbortSignal (busy label while it
 * runs, the error inline); Esc cancels and aborts; a blur with an empty value cancels. Keys never reach the tree.
 */
export function SidebarInlineCreate({ place, modes, initialMode, computerLabel, onClose, indent = 0, style }: SidebarInlineCreateProps) {
  const [modeId, setModeId] = useState<InlineCreateModeId>(() => (modes.some((entry) => entry.id === initialMode) ? initialMode : modes[0]?.id ?? initialMode));
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failedOnce, setFailedOnce] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const closed = useRef(false);
  const mode = modes.find((entry) => entry.id === modeId);
  const picker = modeId === "git-url" ? [] : modes.filter((entry) => entry.id !== "git-url");

  useEffect(() => { input.current?.focus(); }, [modeId]);
  useEffect(() => () => { controller.current?.abort(); }, []);

  const close = (result?: Extract<InlineCreateResult, { ok: true }>) => {
    if (closed.current) return;
    closed.current = true;
    controller.current?.abort();
    onClose(result);
  };

  const submit = async () => {
    if (!mode || busy) return;
    const invalid = mode.validate?.(value, place) ?? null;
    if (invalid) { setError(safeError(invalid)); setFailedOnce(true); return; }
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true);
    setError(null);
    let result: InlineCreateResult;
    try {
      result = await mode.submit(value, place, abort.signal);
    } catch (thrown: unknown) {
      console.warn("[studio] inline create failed:", thrown instanceof Error ? thrown.name : "UnknownError");
      result = { ok: false, error: GENERIC_ERROR };
    }
    if (abort.signal.aborted || closed.current) return;
    controller.current = null;
    setBusy(false);
    if (result.ok) { close(result); return; }
    setError(safeError(result.error));
    setFailedOnce(true);
  };

  if (!mode) return null;
  const prefix = mode.prefix?.(place);
  const label = mode.id === "git-url" ? mode.label : `${mode.label} name`;
  return (
    <div className="st-inline-create" role="group" aria-label={`New in ${computerLabel}`} data-busy={busy ? "true" : undefined}
      style={{ ...style, paddingLeft: 8 + indent }}
      onKeyDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
      {/* A picker of one choice says nothing: it shows with two or more modes. */}
      {picker.length > 1 ? (
        <div className="st-inline-create-modes" role="radiogroup" aria-label="What to create">
          {picker.map((entry) => (
            <button key={entry.id} type="button" role="radio" aria-checked={entry.id === modeId} className="st-inline-create-mode" disabled={busy}
              // Keep the field focused: a mousedown on the picker would blur it (and an empty blur cancels).
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => { setModeId(entry.id); setError(null); }}>
              {entry.label}
            </button>
          ))}
        </div>
      ) : null}
      <div className="st-inline-create-field" data-invalid={error ? "true" : undefined}>
        {prefix ? <span className="st-inline-create-prefix" aria-hidden>{prefix}</span> : null}
        <input
          ref={input}
          className="st-inline-create-input"
          aria-label={label}
          aria-invalid={error ? true : undefined}
          placeholder={mode.placeholder(place)}
          value={value}
          maxLength={1_024}
          readOnly={busy}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => {
            setValue(event.target.value);
            if (failedOnce) setError(mode.validate?.(event.target.value, place) ?? null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") { event.preventDefault(); void submit(); }
            else if (event.key === "Escape") { event.preventDefault(); close(); }
          }}
          onBlur={() => { if (!busy && value.trim() === "") close(); }}
        />
      </div>
      {error ? <div className="st-inline-create-error" role="alert">{error}</div>
        : busy ? <div className="st-inline-create-hint" role="status">{mode.busyLabel}</div>
        : <div className="st-inline-create-hint">{`↵ create on ${computerLabel} · esc cancel`}</div>}
    </div>
  );
}
