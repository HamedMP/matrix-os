/** "Rewound N messages · Undo" (34.12, R2). Always visible at the cut, in reserved space, until a new turn. */
export function RewindMarker({ hiddenMessages, onUndo }: { hiddenMessages: number; onUndo?: () => void }) {
  const label = `Rewound ${hiddenMessages} ${hiddenMessages === 1 ? "message" : "messages"}`;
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
