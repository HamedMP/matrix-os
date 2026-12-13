import { STUDIO_STATUS_ICONS, type StudioStatusKind } from "../icon-map.js";
import { statusLabel } from "./primitive-model.js";

export interface StatusProps {
  status: StudioStatusKind;
  /** Overrides the default accessible name ("Working", "Needs you", …). */
  label?: string;
  /** Older than 60 s: render hollow/dimmed (liveness rule). */
  stale?: boolean;
  /** A dot for compact lists. Working still spins (Hamed 2026-12-13: a static blue dot read as unread). */
  dot?: boolean;
  /** Draw the static mark as a ring so its shape also conveys the state. */
  ring?: boolean;
}

/**
 * Figma Status `3030:9`: working is a 12 px spinner; needs-you, done and failed are r4 dots; idle and
 * "none" an r3 grey dot; offline an r3.25 ring. The spinner becomes a static ring under reduced motion (CSS).
 */
export function Status({ status, label, stale, dot, ring }: StatusProps) {
  const Icon = STUDIO_STATUS_ICONS.working;
  return (
    <span className="st-status" data-status={status} data-stale={stale ? "true" : undefined} role="img" aria-label={label ?? statusLabel(status)}
      title={label ?? statusLabel(status)}>
      {status === "working" ? <Icon aria-hidden strokeWidth={2} /> : (
        <svg className="st-status-dot" viewBox="0 0 14 14" aria-hidden>
          {status === "offline" || ring
            ? <circle cx="7" cy="7" r="3.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
            : <circle cx="7" cy="7" r={status === "idle" || status === "none" ? 3 : 4} fill="currentColor" />}
        </svg>
      )}
    </span>
  );
}
