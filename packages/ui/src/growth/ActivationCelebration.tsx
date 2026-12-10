"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import type { MilestoneEvent } from "@matrix-os/contracts/growth";
import { Dialog } from "../Dialog.js";
import { RecipeRabbit } from "../chat-agents/RecipeRabbit.js";
import { deriveCelebration } from "./celebration.js";
import type { GatewayGrowthClient } from "./growth-client.js";

/**
 * 81.5 "Activation · your agent finished its first task" (Figma `3209:184737`,
 * spec 2793 R-ACT-4, R-ACT-5). Appears once per owner, only for an activation
 * the platform confirmed; it is acknowledged on close or on any action, so a
 * reload never shows it again. Platform unreachable: nothing is shown (the
 * gateway outbox retries and the celebration waits). One 70 ms settle on the
 * mascot, skipped under reduced motion; announced once through a polite live
 * region. Actions whose owner surface is not available are hidden.
 */
export interface ActivationCelebrationProps {
  client: GatewayGrowthClient;
  /** "Give it a bigger task" (WS-4/WS-5 composer). */
  onBiggerTask?: () => void;
  /** "Hatch a rabbit that does this every day" (WS-6); hidden while absent. */
  onHatch?: () => void;
  /** "Share what it did" (C1) with the run to share; hidden while absent. */
  onShare?: (runRef: string) => void;
  /** "See what it did": focus the finished tab. */
  onSeeWhatItDid?: () => void;
  pollMs?: number;
}

const POLL_MS = 10_000;
const SETTLE_MS = 70;

const styles = {
  body: { display: "flex", flexDirection: "column", alignItems: "center", gap: 10, textAlign: "center", fontFamily: "var(--matrix-font-sans)" },
  title: { margin: "4px 0 0", fontSize: "1.125rem", fontWeight: 600 },
  line: { margin: 0, fontSize: "0.875rem", opacity: 0.8 },
  next: { alignSelf: "stretch", margin: "10px 0 0", fontSize: "0.75rem", opacity: 0.6, textAlign: "left" },
  action: {
    alignSelf: "stretch", display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 2, padding: "12px 14px",
    border: "1px solid var(--matrix-border)", borderRadius: "var(--matrix-radius-md)", background: "transparent",
    color: "var(--matrix-fg)", cursor: "pointer", font: "inherit", textAlign: "left",
  },
  actionTitle: { fontSize: "0.875rem", fontWeight: 500 },
  actionSub: { fontSize: "0.75rem", opacity: 0.65 },
  pill: {
    padding: "4px 10px", fontSize: "0.75rem", border: "1px solid var(--matrix-border)", borderRadius: 999,
    background: "transparent", color: "var(--matrix-fg)", cursor: "pointer", font: "inherit",
  },
} satisfies Record<string, CSSProperties>;

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function useConfirmedActivation(client: GatewayGrowthClient, pollMs: number) {
  const [event, setEvent] = useState<MilestoneEvent | null>(null);
  const found = event !== null;
  useEffect(() => {
    if (found) return;
    let cancelled = false;
    const poll = () => {
      client.getCelebration()
        .then((result) => { if (!cancelled && result.celebration) setEvent(result.celebration); })
        .catch((error: unknown) => {
          // Deferred, never faked: the next poll asks again.
          void error;
        });
    };
    poll();
    const interval = setInterval(poll, pollMs);
    return () => { cancelled = true; clearInterval(interval); };
  }, [client, pollMs, found]);
  return event;
}

export function ActivationCelebration(props: ActivationCelebrationProps) {
  return useActivationCelebration(props);
}

export function useActivationCelebration({ client, onBiggerTask, onHatch, onShare, onSeeWhatItDid, pollMs = POLL_MS }: ActivationCelebrationProps) {
  const event = useConfirmedActivation(client, pollMs);
  const [dismissed, setDismissed] = useState(false);
  const [settled, setSettled] = useState(false);
  const acknowledged = useRef(false);
  const view = deriveCelebration(event);
  const open = view !== null && !dismissed;

  useEffect(() => {
    if (!open) return;
    if (prefersReducedMotion()) { setSettled(true); return; }
    const timer = setTimeout(() => setSettled(true), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [open]);

  const finish = useCallback((then?: () => void) => {
    setDismissed(true);
    if (!acknowledged.current) {
      acknowledged.current = true;
      client.acknowledgeCelebration().catch((error: unknown) => {
        // Shown once per session either way; the next session asks again.
        void error;
        acknowledged.current = false;
      });
    }
    then?.();
  }, [client]);

  if (!open || !view) return null;
  return (
    <Dialog open onClose={() => finish()} aria-label={view.title}>
      <div style={styles.body} data-testid="growth-activation-celebration">
        <div style={{ transform: settled ? "scale(1)" : "scale(0.96)", transition: `transform ${SETTLE_MS}ms ease-out` }}>
          <RecipeRabbit id="matrix-activation" name="Matrix" category="productivity" state="success" size="large" />
        </div>
        <h2 style={styles.title}>{view.title}</h2>
        <p style={styles.line} role="status" aria-live="polite">{view.line}</p>
        {onSeeWhatItDid ? <button type="button" style={styles.pill} onClick={() => finish(onSeeWhatItDid)}>See what it did</button> : null}
        <p style={styles.next}>What next</p>
        {onBiggerTask ? (
          <button type="button" style={styles.action} onClick={() => finish(onBiggerTask)}>
            <span style={styles.actionTitle}>Give it a bigger task</span>
            <span style={styles.actionSub}>Agents can work for hours while you do something else.</span>
          </button>
        ) : null}
        {onHatch ? (
          <button type="button" style={styles.action} onClick={() => finish(onHatch)}>
            <span style={styles.actionTitle}>Hatch a rabbit that does this every day</span>
            <span style={styles.actionSub}>A rabbit keeps doing it on a schedule.</span>
          </button>
        ) : null}
        {onShare ? (
          <button type="button" style={styles.action} onClick={() => finish(() => onShare(event!.runRef))}>
            <span style={styles.actionTitle}>Share what it did</span>
            <span style={styles.actionSub}>A clean public page, private details removed.</span>
          </button>
        ) : null}
      </div>
    </Dialog>
  );
}
