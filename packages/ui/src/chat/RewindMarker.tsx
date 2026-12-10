/**
 * Asked when Rewind finds a reply still running (R2). Shown under the chosen message, always visible, so it does not
 * disappear with the hover-only action bar. "Stop and rewind" cancels the run, then rewinds.
 */
export function RewindConfirm({ onConfirm, onCancel, busy = false }: { onConfirm: () => void; onCancel: () => void; busy?: boolean }) {
  const button = "rounded-md px-2 py-1 font-medium focus-visible:outline-2 focus-visible:outline-[var(--accent)] disabled:opacity-50";
  return (
    <div className="my-2 flex flex-wrap items-center gap-2 text-xs" style={{ color: "var(--text-secondary)" }} data-testid="rewind-confirm">
      <span role="alert">A reply is still running. Stop it and rewind?</span>
      <button type="button" disabled={busy} onClick={onConfirm} className={button}
        style={{ color: "var(--text-primary)", background: "var(--surface-hover)" }}>Stop and rewind</button>
      <button type="button" disabled={busy} onClick={onCancel} className={`${button} hover:bg-[var(--surface-hover)]`}
        style={{ color: "var(--text-secondary)" }}>Keep running</button>
    </div>
  );
}

/** "Rewound N messages", shared by the marker and the hosts' keyboard-revert toast. */
export function rewoundMessagesLabel(hiddenMessages: number): string {
  return `Rewound ${hiddenMessages} ${hiddenMessages === 1 ? "message" : "messages"}`;
}

/** "Rewound N messages · Undo" (34.12, R2). Always visible at the cut, in reserved space, until a new turn. */
export function RewindMarker({ hiddenMessages, onUndo }: { hiddenMessages: number; onUndo?: () => void }) {
  const label = rewoundMessagesLabel(hiddenMessages);
  return (
    <div role="status" className="my-2 flex items-center gap-2 text-xs" style={{ color: "var(--text-secondary)" }} data-testid="rewind-marker">
      <span className="h-px flex-1" style={{ background: "var(--border-default)" }} aria-hidden="true" />
      <span>{label}</span>
      {onUndo ? (
        <>
          <span aria-hidden="true">·</span>
          <button type="button" onClick={onUndo} className="font-medium underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            style={{ color: "var(--text-primary)" }}>Undo</button>
        </>
      ) : null}
      <span className="h-px flex-1" style={{ background: "var(--border-default)" }} aria-hidden="true" />
    </div>
  );
}
