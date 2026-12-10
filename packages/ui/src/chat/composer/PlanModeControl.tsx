import { useEffect, useRef } from "react";
import { Tooltip } from "../../Tooltip.js";
import { useChatApprovalDock } from "../chat-approval-dock.js";
import { PLAN_MODE_SENTENCE } from "./plan-mode.js";

/**
 * Composer Plan mode control (34.12 pill, 83.5 Approve plan). Hidden when the agent cannot plan first.
 * ⇧Tab toggles while focus is inside this composer; ⌘↩ (Ctrl+↩) approves when a plan is waiting and the draft is empty,
 * unless a docked tool approval is waiting: that one takes ⌘↩. Studio passes `approveButton={false}` because the
 * Plan card on the reply holds the one Approve plan button.
 */
export function PlanModeControl({ supported, on, onToggle, canApprove = false, onApprove, draftEmpty = true, approveButton = true }: {
  supported: boolean;
  on: boolean;
  onToggle(): void;
  canApprove?: boolean;
  onApprove?(): void;
  draftEmpty?: boolean;
  approveButton?: boolean;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const dockStore = useChatApprovalDock()?.store;
  const latest = useRef({ supported, on, onToggle, canApprove, onApprove, draftEmpty, dockStore });
  useEffect(() => { latest.current = { supported, on, onToggle, canApprove, onApprove, draftEmpty, dockStore }; });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const composer = ref.current?.closest('[data-slot="chat-composer"], .prompt-card');
      const target = event.target instanceof Node ? event.target : null;
      if (!composer || !target || !composer.contains(target)) return;
      const state = latest.current;
      const toolApprovalWaiting = event.defaultPrevented || Boolean(state.dockStore?.getSnapshot().dockedKey);
      if (event.key === "Tab" && event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && state.supported) {
        event.preventDefault();
        state.onToggle();
      } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !toolApprovalWaiting && state.canApprove && state.draftEmpty && state.onApprove) {
        event.preventDefault();
        event.stopPropagation();
        state.onApprove();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, []);
  if (!supported) return <span ref={ref} hidden />;
  return (
    <span ref={ref} className="inline-flex items-center gap-1" data-testid="plan-mode-control">
      <Tooltip content={on ? `${PLAN_MODE_SENTENCE} · ⇧Tab to turn off` : "Plan mode · ⇧Tab"}>
        <button type="button" aria-pressed={on} onClick={onToggle}
          aria-label={on ? `Plan mode · ${PLAN_MODE_SENTENCE}` : "Plan mode"}
          className="inline-flex h-7 items-center rounded-full border px-2.5 text-xs font-medium focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          style={on
            ? { borderColor: "var(--accent)", color: "var(--accent)", background: "color-mix(in srgb, var(--accent) 10%, transparent)" }
            : { borderColor: "var(--border-default)", color: "var(--text-secondary)" }}>
          {on ? "Plan mode" : "Plan"}
        </button>
      </Tooltip>
      {/* `canApprove` comes from the latest completed Plan run, not the toggle: switching away keeps Approve. */}
      {approveButton && canApprove && onApprove ? (
        <button type="button" onClick={onApprove} disabled={!draftEmpty}
          title={draftEmpty ? "Approving switches to Act mode, same agent" : "Send or clear your draft first"}
          className="inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-xs font-medium focus-visible:outline-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50"
          style={{ background: "var(--text-primary)", color: "var(--surface-base, #fff)" }}>
          Approve plan <kbd className="opacity-70">⌘↩</kbd>
        </button>
      ) : null}
    </span>
  );
}
