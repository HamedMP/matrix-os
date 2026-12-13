import { STUDIO_STATUS_ICONS, type StudioStatusKind } from "../icon-map.js";
import { statusLabel } from "./primitive-model.js";

export interface StatusProps {
  status: StudioStatusKind;
  /** Overrides the default accessible name ("Working", "Needs you", …). */
  label?: string;
  /** Older than 60 s: render hollow/dimmed (liveness rule). */
  stale?: boolean;
  /** Show a compact static mark beside text that already names the status. */
  dot?: boolean;
}

/** Figma Status `3030:9`. The working spinner becomes a static ring under reduced motion (CSS). */
export function Status({ status, label, stale, dot }: StatusProps) {
  const Icon = STUDIO_STATUS_ICONS[status];
  return (
    <span className="st-status" data-status={status} data-stale={stale ? "true" : undefined} role="img" aria-label={label ?? statusLabel(status)}>
      {dot ? <svg className="st-status-dot" viewBox="0 0 14 14" aria-hidden>
        {status === "offline"
          ? <circle cx="7" cy="7" r="3.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
          : <circle cx="7" cy="7" r="4" fill="currentColor" />}
      </svg> : <Icon aria-hidden strokeWidth={2} />}
    </span>
  );
}

