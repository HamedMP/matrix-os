import { useEffect, useState, type KeyboardEvent } from "react";
import { approveShortcutAria, isApproveShortcut } from "../chat/chat-approval-dock.js";
import { formatShortcut } from "../studio/primitives/primitive-model.js";
import { digestPrefix, type AgentApproval, type ApprovalDecision } from "@matrix-os/contracts/agents-orchestration";
import { AgentsClientError, type AgentsClient } from "./agents-client.js";
import { PILL_STYLE } from "./inbox-presentation.js";
import { decideDisplayedApproval } from "./approval-actions.js";
import { muted, border } from "./agent-styles.js";

/** Hitstop: a short settle before the transition on approve (quality bar §8), skipped under reduced motion. */
export const APPROVE_SETTLE_MS = 70;

function countdown(until: string, now: number): string {
  const left = Math.max(0, Math.floor((Date.parse(until) - now) / 1000));
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
}

/** "Expires in 21 h 42 min" / "Expires in 12 min" / "Expires in 40 s": a plain expiry (Figma 5.2, 3c.3). */
export function expiryText(until: string, now: number): string {
  const left = Math.max(0, Math.floor((Date.parse(until) - now) / 1000));
  if (left < 60) return `Expires in ${left} s`;
  const minutes = Math.floor(left / 60);
  if (minutes < 60) return `Expires in ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? `Expires in ${hours} h ${minutes % 60} min` : `Expires in ${hours} h`;
}

function reducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

type Phase =
  | { kind: "loading" }
  | { kind: "ready"; approval: AgentApproval }
  | { kind: "deciding"; approval: AgentApproval; decision: ApprovalDecision }
  | { kind: "done"; approval: AgentApproval }
  | { kind: "conflict"; approval: AgentApproval; mine: ApprovalDecision }
  | { kind: "error" };

const DECISION_LABEL: Record<ApprovalDecision, string> = { allow_once: "Approved", allow_session: "Approved for this chat", deny: "Denied" };

/**
 * 6.9 bound approval card: the person decides exactly the prompt they see
 * (digest, session generation, revision). ⌘↵ approves once. A losing surface
 * keeps its choice visible next to the outcome ("Already answered on …").
 */
export function ApprovalCard({ client, approvalId, device, onSettled, autoFocus = false }: {
  client: AgentsClient;
  approvalId: string;
  device: string;
  onSettled?: (approval: AgentApproval) => void;
  autoFocus?: boolean;
}) {
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let live = true;
    client.approvals.get(approvalId).then(
      (approval) => { if (live) setPhase(approval.state === "pending" ? { kind: "ready", approval } : { kind: "done", approval }); },
      (error: unknown) => {
        console.warn("[agents] approval unavailable:", error instanceof AgentsClientError ? error.code : "unknown_error");
        if (live) setPhase({ kind: "error" });
      },
    );
    return () => { live = false; };
  }, [client, approvalId]);

  useEffect(() => {
    if (phase.kind !== "ready") return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [phase.kind]);

  async function decide(decision: ApprovalDecision) {
    if (phase.kind !== "ready") return;
    const approval = phase.approval;
    setPhase({ kind: "deciding", approval, decision });
    try {
      const result = await decideDisplayedApproval(client, approval, decision, device);
      if (decision !== "deny" && !reducedMotion()) await new Promise((resolve) => setTimeout(resolve, APPROVE_SETTLE_MS));
      setPhase({ kind: "done", approval: result.approval });
      onSettled?.(result.approval);
    } catch (error: unknown) {
      if (error instanceof AgentsClientError && error.approval) {
        setPhase({ kind: "conflict", approval: error.approval, mine: decision });
        return;
      }
      setPhase({ kind: "error" });
    }
  }
  return <ApprovalPhaseView shortcutEnabled={autoFocus} phase={phase} now={now} onDecide={(decision) => { void decide(decision); }} />;
}

/** What happened to an approval that this surface did not decide (or that settled). */
function approvalOutcomeText(approval: AgentApproval): string {
  if (approval.state === "decided" || approval.state === "applied") {
    return `${DECISION_LABEL[approval.decision ?? "deny"]}${approval.decidedVia ? ` on ${approval.decidedVia}` : ""}`;
  }
  if (approval.state === "expired") return "Answer in the pane";
  if (approval.state === "resolved_elsewhere") return "Answered in the pane";
  return "Prompt changed: review again";
}

function ApprovalPhaseView({ phase, now, shortcutEnabled, onDecide }: { shortcutEnabled: boolean; phase: Phase; now: number; onDecide(decision: ApprovalDecision): void }) {
  if (phase.kind === "loading") return <p className="text-xs" style={muted}>Loading approval…</p>;
  if (phase.kind === "error") return <p role="alert" className="text-xs">Approval unavailable · open the pane to answer</p>;

  const { approval } = phase;
  if (phase.kind === "conflict") {
    const answered = approval.state === "decided" || approval.state === "applied";
    return <div role="status" className="flex flex-col gap-1 rounded-lg border p-3 text-xs" style={border} data-testid="approval-conflict">
      <p className="font-medium">{answered ? `Already answered on ${approval.decidedVia ?? "another device"}: ${DECISION_LABEL[approval.decision ?? "deny"]}` : approvalOutcomeText(approval)}</p>
      <p style={muted}>Your choice: {DECISION_LABEL[phase.mine]}</p>
    </div>;
  }
  if (phase.kind === "done") {
    return <p role="status" className="text-xs font-medium" data-testid="approval-done">
      {approvalOutcomeText(approval)}
    </p>;
  }
  const deciding = phase.kind === "deciding";
  const shortcut = shortcutEnabled ? approveShortcutAria() : undefined;
  const canApproveOnce = !deciding && approval.options.some(option => option.decision === "allow_once");
  function approveFromCard(event: KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    // Suppress the focused button’s native activation for modified Enter.
    event.preventDefault();
    if (!canApproveOnce || event.repeat || event.nativeEvent.isComposing || !isApproveShortcut(event)) return;
    event.stopPropagation();
    onDecide("allow_once");
  }
  return <div role="group" aria-label="Approval" className="flex flex-col gap-2" data-testid="approval-card"
    onKeyDown={shortcutEnabled ? approveFromCard : undefined}>
    <p className="whitespace-pre-wrap rounded-lg p-2 font-mono text-xs" style={PILL_STYLE.needs_you}>{approval.actionSummary}</p>
    <div className="flex flex-wrap gap-1.5">
      {approval.options.map((option, index) => <button key={option.decision} type="button" disabled={deciding}
        onClick={() => onDecide(option.decision)}
        aria-keyshortcuts={!deciding && option.decision === "allow_once" ? shortcut : undefined}
        className="rounded-md border px-2.5 py-1 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-current disabled:opacity-60"
        style={index === 0 ? { background: "var(--studio-action-primary, var(--primary))", color: "var(--studio-action-primary-fg, var(--primary-foreground))", borderColor: "transparent" } : border}>
        {deciding && phase.decision === option.decision ? `${option.label}…` : option.label}{shortcut && option.decision === "allow_once" ? <span className="ml-1.5 opacity-70" aria-hidden="true">{formatShortcut(shortcut)}</span> : null}
      </button>)}
    </div>
    {/* The binding ids stay one hover away for checking; the card itself shows a plain expiry. */}
    <p className="text-[11px]" style={muted} data-testid="approval-expiry"
      title={`This answer is bound to this exact prompt · gen ${approval.sessionGeneration.slice(0, 8)} · request ${approval.requestId.slice(0, 8)} · digest ${digestPrefix(approval.actionDigest)} · ${countdown(approval.holdUntil, now)} left`}>
      {expiryText(approval.holdUntil, now)}
    </p>
  </div>;
}
