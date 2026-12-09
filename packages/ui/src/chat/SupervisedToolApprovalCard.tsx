import { useEffect, useRef, useState } from "react";
import type { CanonicalChatApprovalDecision } from "@matrix-os/contracts";
import { supervisedToolRetryPrompt, type SupervisedToolApproval } from "@matrix-os/contracts";

const warning = "var(--surface-warning-emphasis, var(--warning, #e0aa52))";
const ink = "var(--text-primary, #171717)";
const paper = "var(--bg-overlay, #fff)";
const muted = "var(--text-secondary, #6e6969)";
const line = "var(--border-default, #e5e5e5)";

function Dot() {
  return <span aria-hidden style={{ width: 7, height: 7, borderRadius: 999, background: warning, flex: "0 0 auto" }} />;
}

export function SupervisedToolApprovalBar({
  label,
  onReview,
}: {
  label: string;
  onReview?: () => void;
}) {
  return (
    <div
      className="mb-2 flex h-9 items-center gap-2 rounded-[10px] border py-1.5 pl-3 pr-1.5"
      style={{ borderColor: warning, background: `color-mix(in srgb, ${warning} 16%, ${paper})` }}
    >
      <Dot />
      <p className="min-w-0 flex-1 truncate text-[13px] font-medium" style={{ color: ink }}>{label}</p>
      {onReview ? (
        <button type="button" className="h-6 rounded-[10px] px-2 text-[13px] font-medium" style={{ color: ink }} onClick={onReview}>
          Review
        </button>
      ) : null}
    </div>
  );
}

function AccessMenu({
  mode,
  onSelect,
}: {
  mode: string | undefined;
  onSelect: (mode: "supervised" | "full_access") => void;
}) {
  const options = [
    { value: "supervised" as const, title: "Supervised", body: "Asks before using tools like web search." },
    { value: "full_access" as const, title: "Full access", body: "Uses tools without asking. Switch back anytime." },
  ];
  const selectedRef = useRef<HTMLButtonElement>(null);
  // Focus enters the menu on open, landing on the current mode (UX guide).
  useEffect(() => { selectedRef.current?.focus(); }, []);
  const current = mode === "full_access" ? "full_access" : "supervised";
  return (
    <div role="menu" aria-label="Permission mode" className="absolute bottom-8 right-0 z-10 w-[280px] rounded-xl border p-1.5 shadow-lg" style={{ borderColor: line, background: paper }}>
      {options.map((option) => {
        const selected = (mode ?? "supervised") === option.value;
        return (
          <button
            key={option.value}
            ref={option.value === current ? selectedRef : undefined}
            type="button"
            role="menuitemradio"
            aria-checked={selected}
            className="flex w-full items-start gap-2 rounded-lg px-2 py-2 text-left"
            onClick={() => onSelect(option.value)}
          >
            <span aria-hidden className="mt-1 size-3 rounded-full border" style={{ borderColor: selected ? ink : line, background: selected ? ink : "transparent" }} />
            <span>
              <span className="block text-[13px] font-medium" style={{ color: ink }}>{option.title}</span>
              <span className="block text-[12px]" style={{ color: muted }}>{option.body}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

function PermissionModeControl({
  mode,
  onSelect,
}: {
  mode: string | undefined;
  onSelect: (mode: "supervised" | "full_access") => void;
}) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  // Light dismiss: Escape closes and returns focus; a press outside the trigger and menu closes.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      triggerRef.current?.focus();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !containerRef.current?.contains(event.target)) setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);
  return (
    <div ref={containerRef} className="relative">
      <button ref={triggerRef} type="button" className="st-approval-access h-6 px-2 text-[12px] font-medium" aria-expanded={open} aria-haspopup="menu" onClick={() => setOpen((current) => !current)}>
        Always allow → Full access
      </button>
      {open ? <AccessMenu mode={mode} onSelect={(next) => { setOpen(false); triggerRef.current?.focus(); onSelect(next); }} /> : null}
    </div>
  );
}

function SettledApproval({
  approval,
  anchorId,
}: {
  approval: Extract<SupervisedToolApproval, { kind: "allowed" | "declined" | "cancelled" }>;
  anchorId?: string;
}) {
  return (
    <div id={anchorId} className="st-approval-settled flex items-center gap-2 text-[13px] font-medium">
      <span aria-hidden>{approval.kind === "allowed" ? "✓" : "×"}</span>
      <span>{approval.line}</span>
    </div>
  );
}

export function SupervisedToolApprovalCard({
  approval,
  anchorId,
  submitting = false,
  permissionMode,
  onDecision,
  onPermissionMode,
  onTryAgain,
  context,
}: {
  approval: SupervisedToolApproval;
  anchorId?: string;
  /** "in <project> · <computer>" beside the actions (Figma 4.2); omitted when the host doesn't know it. */
  context?: string;
  submitting?: boolean;
  permissionMode?: string;
  onDecision?: (decision: CanonicalChatApprovalDecision) => void;
  onPermissionMode?: (mode: "supervised" | "full_access") => void;
  onTryAgain?: (prompt: string) => void;
}) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  if (approval.kind === "allowed" || approval.kind === "declined" || approval.kind === "cancelled") {
    return <SettledApproval approval={approval} anchorId={anchorId} />;
  }
  const expired = approval.kind === "expired";
  // One DOM, two layouts (chat-transcript.css): classic "Needs your approval" kicker over the title, or
  // Studio's Figma 4.2 head (dot · title · pill) with the kicker hidden.
  return (
    <div id={anchorId} role="group" aria-label={expired ? "Request expired" : "Needs your approval"} className="st-approval" data-expired={expired ? "true" : undefined}>
      {expired ? null : <span aria-hidden className="st-approval-dot" />}
      <p className="st-approval-kicker">{expired ? "Request expired" : "Needs your approval"}</p>
      {!expired && approval.details ? (
        <button type="button" className="st-approval-details" aria-expanded={detailsOpen} onClick={() => setDetailsOpen((open) => !open)}>
          See details
        </button>
      ) : null}
      <p className="st-approval-title">{approval.title}</p>
      <span className="st-approval-pill" data-tone={expired ? "neutral" : "needs-you"}>{expired ? "Expired" : "Needs you"}</span>
      <div className="st-approval-summary">
        {approval.summary}
        {detailsOpen && approval.kind === "waiting" && approval.details ? <pre className="st-approval-pre">{approval.details}</pre> : null}
      </div>
      {approval.kind === "waiting" ? (
        <ApprovalActions approval={approval} submitting={submitting} permissionMode={permissionMode} onDecision={onDecision} onPermissionMode={onPermissionMode} context={context} />
      ) : onTryAgain ? (
        <button type="button" className="st-approval-retry" onClick={() => onTryAgain(supervisedToolRetryPrompt(approval.title))}>Try again</button>
      ) : null}
    </div>
  );
}

function ApprovalActions({
  approval,
  submitting,
  permissionMode,
  onDecision,
  onPermissionMode,
  context,
}: {
  approval: Extract<SupervisedToolApproval, { kind: "waiting" }>;
  submitting: boolean;
  permissionMode?: string;
  onDecision?: (decision: CanonicalChatApprovalDecision) => void;
  onPermissionMode?: (mode: "supervised" | "full_access") => void;
  context?: string;
}) {
  const disabled = submitting || !onDecision;
  // Full access applies from the next request, so it also approves this one; Supervised changes nothing.
  const choosePermission = (mode: "supervised" | "full_access") => {
    if (mode !== "full_access" || !onPermissionMode) return;
    onPermissionMode("full_access");
    if (!disabled && approval.allowOnce) onDecision?.("approve");
  };
  return (
    <div className="st-approval-actions">
      {approval.allowOnce ? <button type="button" className="st-approval-btn" data-variant="primary" disabled={disabled} onClick={() => onDecision?.("approve")}>Allow once</button> : null}
      {approval.decline ? <button type="button" className="st-approval-btn" data-variant="ghost" disabled={disabled} onClick={() => onDecision?.("decline")}>Not now</button> : null}
      <span className="flex-1" />
      {context ? <span className="st-approval-context">{context}</span> : null}
      {onPermissionMode ? <PermissionModeControl mode={permissionMode} onSelect={choosePermission} /> : null}
    </div>
  );
}
