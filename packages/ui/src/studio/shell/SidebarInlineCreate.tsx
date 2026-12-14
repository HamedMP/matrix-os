import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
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
  /** Empty focus-out closes without returning focus to the trigger. */
  onLightDismiss?: () => void;
  indent?: number;
  style?: CSSProperties;
}

/**
 * Inline create (Figma 99.2 `3613:967`; contract inline-create.ts): one editable sidebar row under the computer or folder
 * whose "+" opened it. A segmented mode picker (only the host's modes; hidden in git-url mode), the input with its
 * prefix, and "↵ create on <computer> · esc cancel". ↵ validates then submits with an AbortSignal (busy label while it
 * runs, the error inline); Esc cancels and aborts; a blur with an empty value cancels. Keys never reach the tree.
 */
export function SidebarInlineCreate({ place, modes, initialMode, computerLabel, onClose, onLightDismiss, indent = 0, style }: SidebarInlineCreateProps) {
  const [modeId, setModeId] = useState<InlineCreateModeId>(() => (modes.some((entry) => entry.id === initialMode) ? initialMode : modes[0]?.id ?? initialMode));
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failedOnce, setFailedOnce] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const closed = useRef(false);
  const mode = modes.find((entry) => entry.id === modeId);
  const picker = modeId === "git-url" ? [] : modes.filter((entry) => entry.id !== "git-url");

  // The field takes focus when the row opens. A click on a mode returns focus to it; arrow keys keep focus on the picker.
  useEffect(() => {
    const field = input.current;
    const focused = field?.ownerDocument.activeElement;
    if (focused instanceof HTMLElement && focused !== field) opener.current = focused;
    field?.focus();
  }, []);
  useLayoutEffect(() => () => { controller.current?.abort(); }, []);

  const close = (result?: Extract<InlineCreateResult, { ok: true }>, lightDismiss = false) => {
    if (closed.current) return;
    closed.current = true;
    controller.current?.abort();
    if (lightDismiss && onLightDismiss) onLightDismiss();
    else onClose(result);
  };

  const submit = async () => {
    if (!mode || controller.current || closed.current) return;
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
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") {
          event.preventDefault();
          close();
          if (opener.current?.isConnected) opener.current.focus();
        }
      }}
      onClick={(event) => event.stopPropagation()}
      // Focus leaving the whole row with nothing typed cancels; moving between its own controls (Tab into the picker) never does.
      onBlur={(event) => {
        if (busy || value.trim() !== "") return;
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
        close(undefined, true);
      }}>
      {/* A picker of one choice says nothing: it shows with two or more modes. */}
      {picker.length > 1 ? (
        <div className="st-inline-create-modes" role="radiogroup" aria-label="What to create">
          {picker.map((entry, index) => (
            <button key={entry.id} type="button" role="radio" aria-checked={entry.id === modeId} className="st-inline-create-mode" disabled={busy}
              tabIndex={entry.id === modeId ? 0 : -1}
              // Keep the field focused on a click: a mousedown on the picker would move focus off the input.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => { setModeId(entry.id); setError(null); input.current?.focus(); }}
              onKeyDown={(event) => {
                // Roving radio group: ←/→ (and ↑/↓) move to the next mode and choose it, wrapping.
                const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
                if (step === 0) return;
                event.preventDefault();
                const next = picker[(index + step + picker.length) % picker.length]!;
                setModeId(next.id);
                setError(null);
                // The buttons are keyed by mode, so the next one is already in the DOM.
                event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`[data-mode="${next.id}"]`)?.focus();
              }}
              data-mode={entry.id}>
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
          }}
        />
      </div>
      {error ? <div className="st-inline-create-error" role="alert">{error}</div>
        : busy ? <div className="st-inline-create-hint" role="status">{mode.busyLabel}</div>
        : <div className="st-inline-create-hint">{`↵ ${mode.id === "git-url" ? "clone" : "create"} on ${computerLabel} · esc cancel`}</div>}
    </div>
  );
}
