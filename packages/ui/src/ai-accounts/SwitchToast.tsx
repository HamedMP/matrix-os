import type { AccountSwitchEvent } from "@matrix-os/contracts/ai-accounts";
import { ToastCard } from "../studio/shell/ToastCard.js";

/** 5.6. A limit pauses the original run. Only the owner can start its replacement. */
export function SwitchToast({ event, onResume, onDismiss, waitLabel, busy, error }: {
  event: AccountSwitchEvent;
  onResume(): void;
  onDismiss(): void;
  waitLabel?: string | undefined;
  busy?: boolean;
  error?: boolean;
}) {
  if (event.outcome !== "asked" || !event.window || event.resumedAt) return null;
  const account = event.fromLabel ?? "This account";
  const limit = event.window === "5h" ? "5h limit" : event.window === "week" ? "weekly limit" : "limit";
  const canResume = Boolean(event.resumeAvailable && event.toMemberId && event.toLabel);
  const body = error ? "Could not resume this session. Try again or keep it paused."
    : busy ? "Requesting a new run…"
    : canResume ? `This session is paused. Resume it on ${event.toLabel}? Same model.`
    : "This session is paused.";
  return (
    <aside className="mx-account-limit-toast">
      <ToastCard kind="needs-you" title={`${account} hit its ${limit}`} body={body} onDismiss={onDismiss}
        actions={busy ? [] : [
          ...(canResume ? [{ label: `Resume on ${event.toLabel}`, primary: true, onClick: onResume }] : []),
          { label: waitLabel ? `Wait ${waitLabel}` : "Keep paused", onClick: onDismiss },
        ]} />
    </aside>
  );
}
