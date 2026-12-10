"use client";

import { useEffect, useState, type CSSProperties } from "react";
import {
  FIRST_RUN_EXAMPLE_PROMPTS,
  type FirstRunHarness,
  type FirstRunStartResponse,
  type FirstRunState,
} from "@matrix-os/contracts/growth";
import { Button } from "../Button.js";
import { RecipeRabbit } from "../chat-agents/RecipeRabbit.js";
import type { GatewayGrowthClient } from "./growth-client.js";

/**
 * 81.4 "First run on the free cloud computer · start an agent" (Figma
 * `3209:183803`, spec 2793 R-FR-1..5). Overlays its corner (no layout shift).
 * OpenCode on Matrix AI leads; Claude Code and Codex are secondary. Start opens
 * a visible terminal tab (the host focuses it from `onStarted`); prompts
 * prefill and never send; Dismiss is optimistic and comes back with an inline
 * error when the computer refuses. Hidden on own machines, paid computers,
 * after activation and after dismiss.
 */
export interface FirstAgentCardProps {
  client: GatewayGrowthClient;
  onStarted?: (result: FirstRunStartResponse, harness: FirstRunHarness) => void;
  /** Prefills an example prompt into the focused agent tab; never sends. */
  onPrefill?: (text: string) => void;
  /** Optional credit chip text from the credit state (A4), e.g. "Starter credit $5.00". */
  creditChip?: string;
  /** Bumping it re-reads the state (⌘K "Start an agent" after reopen). */
  refreshKey?: number;
}

const ROWS: Array<{ harness: FirstRunHarness; title: string; sub: string; primary: boolean }> = [
  { harness: "opencode", title: "OpenCode · Matrix AI", sub: "Uses your starter credit · no keys needed", primary: true },
  { harness: "claude", title: "Claude Code", sub: "Sign in with your Claude plan, or use credit", primary: false },
  { harness: "codex", title: "Codex", sub: "Sign in with ChatGPT", primary: false },
];

const styles = {
  card: {
    position: "absolute", top: 16, right: 16, zIndex: 5, width: 400, maxWidth: "calc(100% - 32px)", boxSizing: "border-box",
    padding: 18, display: "flex", flexDirection: "column", gap: 12, background: "var(--matrix-card)",
    color: "var(--matrix-card-fg, var(--matrix-fg))", border: "1px solid var(--matrix-border)",
    borderRadius: "var(--matrix-radius-lg)", boxShadow: "0 12px 32px rgba(0,0,0,0.12)", fontFamily: "var(--matrix-font-sans)",
  },
  head: { display: "flex", gap: 12, alignItems: "flex-start" },
  title: { margin: 0, fontSize: "1rem", fontWeight: 600 },
  lead: { margin: "4px 0 0", fontSize: "0.8125rem", lineHeight: 1.4, opacity: 0.75 },
  close: { marginLeft: "auto", background: "none", border: "none", cursor: "pointer", color: "var(--matrix-fg)", opacity: 0.6, fontSize: 16 },
  chip: { alignSelf: "flex-start", padding: "3px 10px", borderRadius: 999, fontSize: "0.75rem", background: "var(--matrix-muted)", color: "var(--matrix-success)" },
  list: { margin: 0, padding: 0, listStyle: "none", border: "1px solid var(--matrix-border)", borderRadius: "var(--matrix-radius-md)", overflow: "hidden" },
  row: { display: "flex", alignItems: "center", gap: 10, padding: "10px 12px", borderTop: "1px solid var(--matrix-border)" },
  rowText: { display: "flex", flexDirection: "column", gap: 2, flex: 1, minWidth: 0 },
  rowTitle: { fontSize: "0.875rem", fontWeight: 500 },
  rowSub: { fontSize: "0.75rem", opacity: 0.65 },
  hint: { margin: 0, fontSize: "0.75rem", opacity: 0.6 },
  promptLink: { background: "none", border: "none", padding: 0, font: "inherit", color: "inherit", textDecoration: "underline", cursor: "pointer" },
  error: { margin: 0, fontSize: "0.75rem", color: "var(--matrix-destructive)" },
} satisfies Record<string, CSSProperties>;

function sleepCopy(minutes: number | undefined): string {
  if (!minutes) return "";
  const amount = minutes >= 60 ? `${Math.round(minutes / 60)} hours` : `${minutes} minutes`;
  return `, until it sleeps after ${amount} idle`;
}

export function FirstAgentCard(props: FirstAgentCardProps) {
  return useFirstAgentCard(props);
}

export function useFirstAgentCard({ client, onStarted, onPrefill, creditChip, refreshKey = 0 }: FirstAgentCardProps) {
  const [state, setState] = useState<FirstRunState | null>(null);
  const [hidden, setHidden] = useState(false);
  const [starting, setStarting] = useState<FirstRunHarness | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    client.getFirstRun()
      .then((next) => { if (!cancelled) { setState(next); setHidden(false); } })
      .catch((failure: unknown) => {
        void failure;
        if (!cancelled) setState({ visible: false, reason: "unknown" });
      });
    return () => { cancelled = true; };
  }, [client, refreshKey]);

  if (!state?.visible || hidden) return null;

  async function dismiss() {
    setHidden(true);
    setError(null);
    try {
      await client.dismissFirstRun();
    } catch (failure: unknown) {
      void failure;
      setHidden(false);
      setError("Couldn't hide this card. Try again.");
    }
  }

  async function start(harness: FirstRunHarness) {
    if (starting) return;
    setStarting(harness);
    setError(null);
    try {
      const result = await client.startFirstRun({ harness });
      onStarted?.(result, harness);
    } catch (failure: unknown) {
      void failure;
      setError("Couldn't open a terminal. Try again.");
    } finally {
      setStarting(null);
    }
  }

  return (
    <section style={styles.card} aria-labelledby="growth-first-agent-title" data-testid="growth-first-agent-card">
      <div style={styles.head}>
        <RecipeRabbit id="matrix-first-agent" name="Matrix" category="engineering" size="small" />
        <div>
          <h2 id="growth-first-agent-title" style={styles.title}>Start your first agent</h2>
          <p style={styles.lead}>Your free cloud computer is ready. Agents keep working when you close the laptop{sleepCopy(state.sleepAfterMinutes)}.</p>
        </div>
        <button type="button" style={styles.close} aria-label="Dismiss" onClick={() => { void dismiss(); }}>×</button>
      </div>
      {creditChip ? <span style={styles.chip}>{creditChip}</span> : null}
      <ul style={styles.list}>
        {ROWS.map((row, index) => (
          <li key={row.harness} style={{ ...styles.row, ...(index === 0 ? { borderTop: "none" } : {}) }}>
            <div style={styles.rowText}>
              <span style={styles.rowTitle}>{row.title}</span>
              <span style={styles.rowSub}>{row.sub}</span>
            </div>
            <Button
              size="sm"
              variant={row.primary ? "primary" : "secondary"}
              aria-label={`Start ${row.title}`}
              aria-busy={starting === row.harness}
              disabled={starting !== null}
              onClick={() => { void start(row.harness); }}
            >
              {starting === row.harness ? "Starting…" : "Start"}
            </Button>
          </li>
        ))}
      </ul>
      {error ? <p role="alert" style={styles.error}>{error}</p> : null}
      <p style={styles.hint}>
        Try:{" "}
        {FIRST_RUN_EXAMPLE_PROMPTS.map((prompt, index) => (
          <span key={prompt}>
            {index > 0 ? " or " : ""}
            {onPrefill
              ? <button type="button" style={styles.promptLink} onClick={() => onPrefill(prompt)}>“{prompt}”</button>
              : <span>“{prompt}”</span>}
          </span>
        ))}
        .
      </p>
    </section>
  );
}
