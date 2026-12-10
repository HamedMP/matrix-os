"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { CreditState, DailyLimitAction } from "@matrix-os/contracts/growth";
import { Button } from "../Button.js";
import { Dialog } from "../Dialog.js";
import { deriveCreditBanner, describeReset, formatUsd, isDailyLimitReached, type CreditBannerMemory } from "./credit.js";
import type { GatewayGrowthClient } from "./growth-client.js";

/**
 * 81.8 "Starter credit · low credit and daily limit reached" (Figma
 * `3209:187568`, spec 2793 R-CR-5, R-CR-6). The banner overlays its slot (no
 * layout shift) and needs two low reads 5 s apart; its dismiss is optimistic
 * and local. The daily-limit dialog offers four ways forward; an action whose
 * host path is missing is disabled with copy, never hidden. No raw 402 reaches
 * the person: this reads the credit state, not refusals.
 */
const POLL_MS = 5_000;

export interface CreditNoticesProps {
  client: Pick<GatewayGrowthClient, "getCreditState">;
  onAddCredit?: () => void;
  onUseOwnKey?: () => void;
  onUpgradeStarter?: () => void;
  /** Starter's daily cap copy from the billing catalog (WS-15), e.g. "daily cap $10". */
  starterCapCopy?: string;
  onAction?: (action: DailyLimitAction) => void;
  pollMs?: number;
  now?: () => number;
}

const styles = {
  banner: {
    position: "absolute", top: 12, left: "50%", transform: "translateX(-50%)", zIndex: 4, width: "min(740px, calc(100% - 32px))",
    boxSizing: "border-box", display: "flex", alignItems: "center", gap: 10, padding: "8px 14px", borderRadius: "var(--matrix-radius-md)",
    background: "var(--matrix-muted)", color: "var(--matrix-warning)", fontSize: "0.8125rem",
    fontFamily: "var(--matrix-font-sans)",
  },
  bannerAction: { marginLeft: "auto", display: "flex", gap: 8 },
  link: { background: "none", border: "none", font: "inherit", color: "inherit", cursor: "pointer", fontWeight: 500 },
  title: { margin: 0, fontSize: "1rem", fontWeight: 600 },
  lead: { margin: "6px 0 10px", fontSize: "0.8125rem", opacity: 0.75 },
  row: { display: "flex", alignItems: "center", gap: 12, padding: "10px 0", borderTop: "1px solid var(--matrix-border)", fontFamily: "var(--matrix-font-sans)" },
  rowText: { flex: 1, display: "flex", flexDirection: "column", gap: 2 },
  rowTitle: { fontSize: "0.875rem", fontWeight: 500 },
  rowSub: { fontSize: "0.75rem", opacity: 0.65 },
} satisfies Record<string, CSSProperties>;

function useCreditState(client: CreditNoticesProps["client"], pollMs: number) {
  const [state, setState] = useState<CreditState | null>(null);
  useEffect(() => {
    let cancelled = false;
    const poll = () => {
      client.getCreditState()
        .then((next) => { if (!cancelled) setState(next); })
        .catch((error: unknown) => {
          // Keep the last known state; it is marked by its computedAt.
          void error;
        });
    };
    poll();
    const interval = setInterval(poll, pollMs);
    return () => { cancelled = true; clearInterval(interval); };
  }, [client, pollMs]);
  return state;
}

function useBanner(state: CreditState | null, now: () => number) {
  const memory = useRef<CreditBannerMemory>({});
  const [view, setView] = useState({ show: false, label: "" });
  useEffect(() => {
    if (!state) return;
    const derived = deriveCreditBanner(state, memory.current, now());
    memory.current = derived.memory;
    setView({ show: derived.show, label: derived.label });
  }, [state, now]);
  return {
    ...view,
    dismiss: () => {
      if (!state) return;
      memory.current = { ...memory.current, dismissedAtMicrousd: state.promotionalRemainingMicrousd };
      setView((current) => ({ ...current, show: false }));
    },
  };
}

const defaultNow = () => Date.now();

export function CreditNotices(props: CreditNoticesProps) {
  return useCreditNotices(props);
}

export function useCreditNotices({ client, onAddCredit, onUseOwnKey, onUpgradeStarter, starterCapCopy, onAction, pollMs = POLL_MS, now = defaultNow }: CreditNoticesProps) {
  const state = useCreditState(client, pollMs);
  const banner = useBanner(state, now);
  const [limitClosedFor, setLimitClosedFor] = useState<string | null>(null);
  const limitOpen = state !== null && isDailyLimitReached(state) && limitClosedFor !== state.resetAt;

  const act = (action: DailyLimitAction, then?: () => void) => {
    onAction?.(action);
    if (state) setLimitClosedFor(state.resetAt);
    then?.();
  };

  if (!banner.show && !limitOpen) return null;

  return (
    <>
      {banner.show ? (
        <div role="status" style={styles.banner} data-testid="growth-credit-low-banner">
          <span>{banner.label}</span>
          <span style={styles.bannerAction}>
            {onAddCredit ? <button type="button" style={styles.link} onClick={onAddCredit}>Add credit</button> : null}
            <button type="button" style={styles.link} aria-label="Dismiss" onClick={banner.dismiss}>×</button>
          </span>
        </div>
      ) : null}
      {limitOpen && state ? (
        <DailyLimitDialog
          state={state} now={now} act={act} starterCapCopy={starterCapCopy}
          onAddCredit={onAddCredit} onUseOwnKey={onUseOwnKey} onUpgradeStarter={onUpgradeStarter}
        />
      ) : null}
    </>
  );
}

function DailyLimitDialog({ state, now, act, starterCapCopy, onAddCredit, onUseOwnKey, onUpgradeStarter }: {
  state: CreditState;
  now: () => number;
  act: (action: DailyLimitAction, then?: () => void) => void;
  starterCapCopy?: string;
  onAddCredit?: () => void;
  onUseOwnKey?: () => void;
  onUpgradeStarter?: () => void;
}) {
  const addCopy = onAddCredit ? `Lifts today's cap${state.addonNeverExpires ? "; credit never expires" : ""}` : "Checkout is unavailable right now";
  const starterCopy = onUpgradeStarter ? `Always on${starterCapCopy ? `, ${starterCapCopy}` : ""}` : "Checkout is unavailable right now";
  return (
    <Dialog open onClose={() => act("wait")} aria-label="Today's AI limit reached">
          <div data-testid="growth-daily-limit-dialog">
            <h2 style={styles.title}>Today's AI limit reached</h2>
            <p style={styles.lead}>
              The free plan includes up to {formatUsd(state.dailyCapMicrousd ?? 0)} of Matrix AI a day so credit lasts. You used {formatUsd(state.spentTodayMicrousd)} today.
            </p>
            <div style={styles.row}>
              <div style={styles.rowText}>
                <span style={styles.rowTitle}>Wait until tomorrow</span>
                <span style={styles.rowSub}>{describeReset(state.resetAt, now())}</span>
              </div>
              <Button size="sm" variant="ghost" onClick={() => act("wait")}>Okay</Button>
            </div>
            <div style={styles.row}>
              <div style={styles.rowText}>
                <span style={styles.rowTitle}>Add $10 of credit</span>
                <span style={styles.rowSub}>{addCopy}</span>
              </div>
              <Button size="sm" disabled={!onAddCredit} onClick={() => act("add_credit", onAddCredit)}>Add credit</Button>
            </div>
            <div style={styles.row}>
              <div style={styles.rowText}>
                <span style={styles.rowTitle}>Use your own key or plan</span>
                <span style={styles.rowSub}>Claude, OpenAI or any OpenAI-compatible key</span>
              </div>
              <Button size="sm" variant="secondary" disabled={!onUseOwnKey} onClick={() => act("own_key", onUseOwnKey)}>Connect</Button>
            </div>
            <div style={styles.row}>
              <div style={styles.rowText}>
                <span style={styles.rowTitle}>Upgrade to Starter</span>
                <span style={styles.rowSub}>{starterCopy}</span>
              </div>
              <Button size="sm" variant="secondary" disabled={!onUpgradeStarter} onClick={() => act("upgrade_starter", onUpgradeStarter)}>See Starter</Button>
            </div>
          </div>
        </Dialog>
  );
}
