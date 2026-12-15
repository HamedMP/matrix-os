"use client";

/**
 * What the composer tells the owner above the pill (design: SysComposer
 * "done"): what Matrix just built, or why a turn failed. The working state is
 * drawn inside the pill itself, so it is not here.
 */
import { CheckIcon, CircleAlertIcon } from "@/lib/hugeicons";

export function ComposerStatus({ note, error }: { note: string | null; error: string | null }) {
  if (error) {
    return (
      <p role="alert" className="bb-toast" data-tone="error">
        <span className="bb-toast-icon" aria-hidden>
          <CircleAlertIcon size={18} strokeWidth={1.8} />
        </span>
        {error}
      </p>
    );
  }
  if (note) {
    return (
      <p role="status" className="bb-toast" data-tone="done">
        <span className="bb-toast-icon" aria-hidden>
          <CheckIcon size={18} strokeWidth={1.8} />
        </span>
        {note}
      </p>
    );
  }
  return null;
}
