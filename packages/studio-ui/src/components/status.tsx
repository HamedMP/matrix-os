import { cx } from "../lib/cx";

/**
 * Studio/Status (3030:31): one status lane for terminals, chats and agents.
 * Working spins; Needs you is the only orange; Done fades to idle after you look.
 */
export type AgentStatus = "working" | "needs-you" | "done" | "failed" | "idle" | "offline";

export const STATUS_LABEL: Record<AgentStatus, string> = {
  working: "Working",
  "needs-you": "Needs you",
  done: "Done",
  failed: "Failed",
  idle: "Idle",
  offline: "Offline",
};

/** The 14px state glyph. `none` keeps the slot so rows stay aligned. */
export function StatusGlyph({ status, size = 14, className, label }: { status: AgentStatus | "none"; size?: number; className?: string; label?: string }) {
  if (status === "none") return <span aria-hidden className={cx("inline-block shrink-0", className)} style={{ width: size, height: size }} />;
  return (
    <span role="img" aria-label={label ?? STATUS_LABEL[status]} className={cx("inline-flex shrink-0 items-center justify-center", className)} style={{ width: size, height: size }}>
      {status === "working" ? (
        <Spinner size={Math.round((size * 12) / 14)} />
      ) : (
        <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden>
          {status === "offline" ? (
            <circle cx="7" cy="7" r="3.25" fill="none" strokeWidth="1.5" stroke="var(--status-idle)" />
          ) : (
            <circle cx="7" cy="7" r={status === "idle" ? 3 : 4} fill={`var(--status-${status})`} className="transition-[fill] duration-[var(--motion-status)]" />
          )}
        </svg>
      )}
    </span>
  );
}

/** The working arc: 3/4 circle, 1s linear spin. Reduced motion shows a static arc. */
export function Spinner({ size = 12, color = "var(--status-working)", className }: { size?: number; color?: string; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" fill="none" aria-hidden className={cx("animate-spin [animation-duration:var(--motion-spinner)] motion-reduce:animate-none", className)}>
      <path d="M10.5 6a4.5 4.5 0 1 1-3.11-4.28" stroke={color} strokeWidth={1.33} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export type DotTone = "working" | "needs-you" | "done" | "failed" | "idle" | "info" | "brand";

/** A small solid dot (6px default): connection state, unread, dirty. */
export function Dot({ tone, size = 6, className, ring = false }: { tone: DotTone | "primary"; size?: number; className?: string; ring?: boolean }) {
  const color = tone === "brand" ? "var(--brand-accent)" : tone === "primary" ? "var(--text-primary)" : `var(--status-${tone})`;
  return (
    <span
      aria-hidden
      className={cx("inline-block shrink-0 rounded-full", className)}
      style={ring ? { width: size, height: size, border: `1px solid ${color}` } : { width: size, height: size, background: color }}
    />
  );
}
