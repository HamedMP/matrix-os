import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import type { CanonicalChatApprovalDecision } from "@matrix-os/contracts";
import { supervisedToolApprovalCopy, supervisedToolApprovalSubject, supervisedToolRetryPrompt, type SupervisedToolApproval } from "@matrix-os/contracts";
import { Kbd } from "../studio/primitives/Kbd.js";
import {
  approveShortcutAria, captureTranscriptPlace, isApproveShortcut, restoreTranscriptPlace, useChatApprovalDock, useChatApprovalDockSnapshot,
  type ApprovalShortcutOutcome, type ChatApprovalDockStore, type TranscriptPlace,
} from "./chat-approval-dock.js";
import { ChatApprovalFilePreview } from "./ChatApprovalFilePreview.js";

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
  // Studio docks the waiting card itself above the composer, so the bar would repeat it.
  const docked = useChatApprovalDockSnapshot(useChatApprovalDock()?.store).dockedKey !== null;
  if (docked) return null;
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

interface SupervisedToolApprovalCardProps {
  approval: SupervisedToolApproval;
  anchorId?: string;
  runId?: string;
  approvalId?: string;
  /** "in <project> · <computer>" beside the actions (Figma 4.2); omitted when the host doesn't know it. */
  context?: string;
  submitting?: boolean;
  permissionMode?: string;
  onDecision?: (decision: CanonicalChatApprovalDecision) => void;
  onPermissionMode?: (mode: "supervised" | "full_access") => void;
  onTryAgain?: (prompt: string) => void;
}

/** What ⌘↵ may do for this card: approve once, never a session grant or Full access. */
function approveByShortcut({ approval, submitting, onDecision }: Pick<SupervisedToolApprovalCardProps, "approval" | "submitting" | "onDecision">): ApprovalShortcutOutcome {
  if (approval.kind !== "waiting" || !approval.allowOnce || !onDecision) return "unavailable";
  if (submitting) return "busy";
  onDecision("approve");
  return "approved";
}

export function SupervisedToolApprovalCard(props: SupervisedToolApprovalCardProps) {
  const dock = useChatApprovalDock();
  const { approval, anchorId } = props;
  if (approval.kind === "allowed" || approval.kind === "declined" || approval.kind === "cancelled") {
    return <SettledApproval approval={approval} anchorId={anchorId} />;
  }
  const context = props.context ?? dock?.context;
  // Studio: the oldest waiting card docks above the composer and ⌘↵ approves it (Figma 4.2).
  if (dock && anchorId && approval.kind === "waiting") return <DockableApproval {...props} approval={approval} anchorId={anchorId} context={context} store={dock.store} />;
  return <ApprovalCardBody {...props} approval={approval} context={context} studio={Boolean(dock)} />;
}

function DockableApproval({ store, ...props }: SupervisedToolApprovalCardProps & {
  approval: Extract<SupervisedToolApproval, { kind: "waiting" }>;
  anchorId: string;
  store: ChatApprovalDockStore;
}) {
  const { anchorId, approval, approvalId, runId, onDecision } = props;
  const { chatId, readApprovalDiff } = useChatApprovalDock() ?? {};
  const slotRef = useRef<HTMLDivElement>(null);
  const place = useRef<TranscriptPlace | null>(null);
  const latest = useRef(props);
  useLayoutEffect(() => { latest.current = props; });
  const snapshot = useChatApprovalDockSnapshot(store);
  const dockElement = snapshot.dockedKey === anchorId ? snapshot.dock : null;
  // Before registering: on mount this consumes nothing, so the capture taken when the card docks survives to the swap.
  useLayoutEffect(() => {
    const before = place.current;
    place.current = null;
    if (before && slotRef.current) restoreTranscriptPlace(slotRef.current, before);
  }, [dockElement]);
  useLayoutEffect(() => {
    const slot = slotRef.current;
    if (!slot) return;
    return store.register({
      key: anchorId,
      slot,
      approve: () => approveByShortcut(latest.current),
      capture: () => { place.current = captureTranscriptPlace(slot); },
    });
  }, [store, anchorId]);
  const focusSeq = snapshot.focus?.key === anchorId ? snapshot.focus.seq : null;
  const card = <ApprovalCardBody {...props} studio focusSeq={focusSeq} onFocusLeave={() => { if (focusSeq !== null) store.requestFocus(null); }} />;
  return (
    <div ref={slotRef} data-approval-slot="">
      {dockElement ? (
        <>
          <button type="button" className="st-approval-marker" data-approval-marker="" onClick={() => store.requestFocus(anchorId)}>
            <span aria-hidden className="st-approval-marker-dot" />
            Waiting for your approval below
          </button>
          {createPortal(<>
            {chatId && runId && approvalId && readApprovalDiff && onDecision && approval.ask === supervisedToolApprovalCopy("Edit").ask ? (
              <ChatApprovalFilePreview key={`${chatId}:${runId}:${approvalId}`} chatId={chatId} runId={runId}
                approvalId={approvalId} readApprovalDiff={readApprovalDiff} />
            ) : null}
            {card}
          </>, dockElement)}
        </>
      ) : card}
    </div>
  );
}

/**
 * Studio's waiting card (Figma 4.2): "<agent> wants to <verb>" over the bare subject in a mono box. The subject is the one
 * the gateway already bounded for the title; without one the box keeps the explanation. Classic keeps the title.
 */
function approvalHead(approval: Exclude<SupervisedToolApproval, { kind: "allowed" | "declined" | "cancelled" }>, studio: boolean, agent: string | undefined) {
  if (!studio || approval.kind !== "waiting") return { title: approval.title, command: undefined };
  return { title: `${agent ?? "Matrix"} wants to ${approval.ask}`, command: approval.subject };
}

function ApprovalRetry({ title, onTryAgain }: { title: string; onTryAgain?: (prompt: string) => void }) {
  if (!onTryAgain) return null;
  return <button type="button" className="st-approval-retry" onClick={() => onTryAgain(supervisedToolRetryPrompt(title))}>Try again</button>;
}

function ApprovalCardBody({
  approval,
  anchorId,
  submitting = false,
  permissionMode,
  onDecision,
  onPermissionMode,
  onTryAgain,
  context,
  studio,
  focusSeq = null,
  onFocusLeave,
}: SupervisedToolApprovalCardProps & {
  approval: Exclude<SupervisedToolApproval, { kind: "allowed" | "declined" | "cancelled" }>;
  studio: boolean;
  /** A focus request for this card (the composer's ⌘↵ moved on to it, or its marker was clicked). */
  focusSeq?: number | null;
  onFocusLeave?: () => void;
}) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const groupRef = useRef<HTMLDivElement>(null);
  const agent = useChatApprovalDock()?.agent;
  // Also after a remount into the dock: the request stays until focus leaves the card.
  useEffect(() => {
    if (focusSeq === null) return;
    const group = groupRef.current;
    const target = group?.querySelector<HTMLElement>('[data-approval-primary]:not(:disabled)') ?? group;
    target?.focus();
  }, [focusSeq]);
  const expired = approval.kind === "expired";
  // Figma 3b.4: Studio shows the tool name, then the request's subject (command, path, query) in mono instead of prose.
  const subject = approval.kind === "waiting" ? supervisedToolApprovalSubject(approval) : undefined;
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!studio || !isApproveShortcut(event)) return;
    if (approveByShortcut({ approval, submitting, onDecision }) !== "approved") return;
    event.preventDefault();
    event.stopPropagation();
  };
  const { title, command } = approvalHead(approval, studio, agent);
  // One DOM, two layouts (chat-transcript.css): classic "Needs your approval" kicker over the title, or
  // Studio's Figma 4.2 head (dot · title · pill) with the kicker hidden.
  return (
    <div id={anchorId} ref={groupRef} tabIndex={studio ? -1 : undefined} role="group" aria-label={expired ? "Request expired" : "Needs your approval"} className="st-approval" data-expired={expired ? "true" : undefined} data-has-subject={subject ? "true" : undefined}
      onKeyDown={onKeyDown}
      onBlur={(event) => { if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) onFocusLeave?.(); }}>
      {expired ? null : <span aria-hidden className="st-approval-dot" />}
      <p className="st-approval-kicker">{expired ? "Request expired" : "Needs your approval"}</p>
      {!expired && approval.details ? (
        <button type="button" className="st-approval-details" aria-expanded={detailsOpen} onClick={() => setDetailsOpen((open) => !open)}>
          See details
        </button>
      ) : null}
      <p className="st-approval-title">{title}</p>
      <span className="st-approval-pill" data-tone={expired ? "neutral" : "needs-you"}>{expired ? "Expired" : "Needs you"}</span>
      <div className="st-approval-summary" data-command={command ? "" : undefined}>
        {command ? <code className="st-approval-command">{command}</code> : approval.summary}
        {detailsOpen && approval.kind === "waiting" && approval.details ? <pre className="st-approval-pre">{approval.details}</pre> : null}
      </div>
      {approval.kind === "waiting" ? (
        <ApprovalActions approval={approval} submitting={submitting} permissionMode={permissionMode} onDecision={onDecision} onPermissionMode={onPermissionMode} context={context} studio={studio} />
      ) : <ApprovalRetry title={approval.title} onTryAgain={onTryAgain} />}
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
  studio,
}: {
  approval: Extract<SupervisedToolApproval, { kind: "waiting" }>;
  submitting: boolean;
  permissionMode?: string;
  onDecision?: (decision: CanonicalChatApprovalDecision) => void;
  onPermissionMode?: (mode: "supervised" | "full_access") => void;
  context?: string;
  /** Studio owns ⌘↵ (Figma 4.2): its hint and aria-keyshortcuts show only there. */
  studio: boolean;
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
      {approval.allowOnce ? (
        <button type="button" className="st-approval-btn" data-variant="primary" data-approval-primary="" disabled={disabled}
          aria-keyshortcuts={studio ? approveShortcutAria() : undefined} onClick={() => onDecision?.("approve")}>{studio ? "Approve" : "Allow once"}</button>
      ) : null}
      {approval.allowForChat ? <button type="button" className="st-approval-btn" data-variant="secondary" disabled={disabled} onClick={() => onDecision?.("approve_for_session")}>Approve for this chat</button> : null}
      {approval.decline ? <button type="button" className="st-approval-btn" data-variant="ghost" disabled={disabled} onClick={() => onDecision?.("decline")}>{studio ? "Deny" : "Not now"}</button> : null}
      <span className="flex-1" />
      {context ? <span className="st-approval-context">{context}</span> : null}
      {studio && approval.allowOnce ? <Kbd shortcut="Mod+Enter" /> : null}
      {onPermissionMode ? <PermissionModeControl mode={permissionMode} onSelect={choosePermission} /> : null}
    </div>
  );
}
