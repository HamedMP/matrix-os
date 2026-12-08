"use client";

import { useEffect, useState, type CSSProperties } from "react";
import type { ReferralSummary } from "@matrix-os/contracts/growth";
import { Button } from "../Button.js";
import { formatUsd } from "./credit.js";

/**
 * 81.13 "Referral · give a friend $5 of credit" (Figma `3210:187000`, spec 2793
 * R-REF-3), mounted below Plan in Settings · Billing (WS-15). Counts are exact
 * table counts; zero is a true zero. Email opens the person's own mail client;
 * Matrix sends no referral email.
 */
export interface ReferralRowProps {
  client: { getReferral(): Promise<ReferralSummary> };
}

const styles = {
  row: { display: "flex", flexDirection: "column", gap: 10, padding: "14px 0", fontFamily: "var(--matrix-font-sans)" },
  title: { margin: 0, fontSize: "0.9375rem", fontWeight: 600 },
  sub: { margin: 0, fontSize: "0.8125rem", opacity: 0.7 },
  linkRow: { display: "flex", gap: 8, alignItems: "center" },
  link: {
    flex: 1, minWidth: 0, padding: "7px 10px", border: "1px solid var(--matrix-border)", borderRadius: "var(--matrix-radius-md)",
    fontFamily: "var(--matrix-font-mono, monospace)", fontSize: "0.8125rem", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
  },
  counts: { display: "flex", gap: 24, fontSize: "0.8125rem" },
  count: { display: "flex", flexDirection: "column", gap: 2 },
  number: { fontSize: "1rem", fontWeight: 600 },
  skeleton: { display: "inline-block", width: 24, height: 14, borderRadius: 3, background: "var(--matrix-muted, #eee)" },
  error: { margin: 0, fontSize: "0.8125rem", color: "var(--matrix-destructive, #b42318)" },
} satisfies Record<string, CSSProperties>;

export function ReferralRow({ client }: ReferralRowProps) {
  const [summary, setSummary] = useState<ReferralSummary | null>(null);
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => { if (!cancelled) setSlow(true); }, 150);
    client.getReferral()
      .then((next) => { if (!cancelled) setSummary(next); })
      .catch((error: unknown) => {
        void error;
        if (!cancelled) setFailed(true);
      })
      .finally(() => clearTimeout(timer));
    return () => { cancelled = true; clearTimeout(timer); };
  }, [client]);

  if (failed) return <p role="alert" style={styles.error}>Referrals are unavailable right now.</p>;
  const friend = summary ? formatUsd(summary.friendMicrousd).replace(/\.00$/, "") : "$5";
  const referrer = summary ? formatUsd(summary.referrerMicrousd).replace(/\.00$/, "") : "$5";
  const cap = summary ? formatUsd(summary.monthlyCapMicrousd).replace(/\.00$/, "") : "$50";
  const mailto = summary
    ? `mailto:?subject=${encodeURIComponent(`${friend} of AI credit on Matrix`)}&body=${encodeURIComponent(`Get your own agent computer: ${summary.link}`)}`
    : undefined;
  const value = (n: number | undefined, money = false) => (n === undefined
    ? (slow ? <span style={styles.skeleton} aria-hidden /> : null)
    : <span style={styles.number}>{money ? formatUsd(n) : n}</span>);

  return (
    <section style={styles.row} aria-labelledby="growth-referral-title" data-testid="growth-referral-row">
      <h3 id="growth-referral-title" style={styles.title}>Give a friend {friend} of credit</h3>
      <p style={styles.sub}>They get {friend} when their computer is ready. You get {referrer} when they finish their first task, up to {cap} a month.</p>
      <div style={styles.linkRow}>
        <span style={styles.link}>{summary?.link ?? " "}</span>
        <Button size="sm" variant="secondary" disabled={!summary} onClick={() => {
          if (!summary) return;
          void navigator.clipboard?.writeText(summary.link).then(() => setCopied(true)).catch((error: unknown) => {
            void error;
            setCopied(false);
          });
        }}>{copied ? "Copied" : "Copy"}</Button>
        <Button size="sm" variant="secondary" disabled={!mailto} onClick={() => { if (mailto) window.location.href = mailto; }}>Email</Button>
      </div>
      <div style={styles.counts}>
        <span style={styles.count}>{value(summary?.invited)}<span>Invited</span></span>
        <span style={styles.count}>{value(summary?.joined)}<span>Joined</span></span>
        <span style={styles.count}>{value(summary?.earnedMicrousd, true)}<span>Earned</span></span>
      </div>
    </section>
  );
}

const FIRST_TOUCH_KEY = "matrix_first_touch_v1";
const ATTACHED_KEY = "matrix_referral_attached_v1";

/**
 * After sign-up, attaches the `ref` kept in first touch once (R-ATT-1, R-REF-1).
 * Storage failures (sandboxed or private windows) skip silently with a log;
 * the platform rejects a stale or invalid code.
 */
export async function attachReferralFromFirstTouch(client: { attachReferral(input: { code: string }): Promise<unknown> }): Promise<void> {
  if (typeof window === "undefined") return;
  let code: string | undefined;
  try {
    if (window.localStorage.getItem(ATTACHED_KEY)) return;
    const raw = window.localStorage.getItem(FIRST_TOUCH_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    const ref = parsed && typeof parsed === "object" ? (parsed as { ref?: unknown }).ref : undefined;
    code = typeof ref === "string" && /^[a-z0-9]{3,12}-[A-Za-z0-9]{3}$/.test(ref) ? ref : undefined;
  } catch (error: unknown) {
    console.warn("[growth] first touch unreadable", error instanceof Error ? error.name : "unknown");
    return;
  }
  if (!code) return;
  await client.attachReferral({ code });
  try {
    window.localStorage.setItem(ATTACHED_KEY, "1");
  } catch (error: unknown) {
    console.warn("[growth] referral attach not remembered", error instanceof Error ? error.name : "unknown");
  }
}
