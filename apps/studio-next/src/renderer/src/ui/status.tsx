/** Studio/Status (Figma 3030:13..28): the 14px state glyph used on rows and tabs. */
export type AgentStatus = "working" | "needs-you" | "done" | "failed" | "idle" | "offline";

const LABEL: Record<AgentStatus, string> = {
  working: "Working", "needs-you": "Needs you", done: "Done", failed: "Failed", idle: "Idle", offline: "Offline",
};

export function StatusGlyph({ status, size = 14, className }: { status: AgentStatus; size?: number; className?: string }) {
  return (
    <span role="img" aria-label={LABEL[status]} className={`inline-flex shrink-0 items-center justify-center ${className ?? ""}`} style={{ width: size, height: size }}>
      {status === "working" ? <Spinner size={12} /> : (
        <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden>
          {status === "offline"
            ? <circle cx="7" cy="7" r="3.25" fill="none" strokeWidth="1.5" stroke="var(--status-idle)" />
            : <circle cx="7" cy="7" r={status === "idle" ? 3 : 4} fill={`var(--status-${status})`} />}
        </svg>
      )}
    </span>
  );
}

/** The working arc (Figma status icon): 3/4 circle in status/working, spinning. Set `color` to change tone. */
export function Spinner({ size = 12, color = "var(--status-working)" }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" fill="none" aria-hidden className="animate-spin [animation-duration:1.2s] motion-reduce:animate-none">
      <path
        d="M10.5 6a4.5 4.5 0 1 1-3.11-4.28"
        stroke={color}
        strokeWidth={1.33}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** A colored dot (6px) for connection state on computer rows. */
export function Dot({ tone, size = 6 }: { tone: "done" | "working" | "needs-you" | "failed" | "idle"; size?: number }) {
  return <span aria-hidden className="inline-block shrink-0 rounded-full" style={{ width: size, height: size, background: `var(--status-${tone})` }} />;
}

/** Studio/Pill (3030:43): a small tinted label such as "Needs you" or "Online". */
export function Pill({ tone, children }: { tone: "needs-you" | "done" | "working" | "failed"; children: string }) {
  return (
    <span className="type-caption-medium inline-flex items-center rounded-[4px] px-1.5 py-0.5" style={{ background: `var(--tint-${tone})`, color: `var(--tint-text-${tone})` }}>
      {children}
    </span>
  );
}
