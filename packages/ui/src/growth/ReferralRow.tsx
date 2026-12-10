"use client";

import { Copy, Mail } from "lucide-react";
import { useEffect, useId, useState } from "react";
import {
  REFERRAL_FRIEND_MICROUSD, REFERRAL_MONTHLY_CAP_MICROUSD, REFERRAL_REFERRER_MICROUSD, type ReferralSummary,
} from "@matrix-os/contracts/growth";
import { Button } from "../Button.js";
import { Input } from "../Input.js";
import { formatUsd } from "./credit.js";
import "./referral-row.css";

/**
 * 81.13 "Referral · give a friend $5 of credit" (Figma `3210:187000`, spec 2793
 * R-REF-3), mounted below Plan in Settings · Billing (WS-15). Counts are exact
 * table counts; zero is a true zero. Email opens the person's own mail client;
 * Matrix sends no referral email.
 */
export interface ReferralRowProps {
  client: { getReferral(): Promise<ReferralSummary> };
}

const shortCredit = (amount: number) => formatUsd(amount).replace(/\.00$/, "");

export function ReferralRow({ client }: ReferralRowProps) {
  const [summary, setSummary] = useState<ReferralSummary | null>(null);
  const [failed, setFailed] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "unavailable">("idle");
  const [slow, setSlow] = useState(false);
  const titleId = useId();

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

  if (failed) return <p role="alert" className="growth-referral-error">Referrals are unavailable right now.</p>;
  const friend = shortCredit(summary?.friendMicrousd ?? REFERRAL_FRIEND_MICROUSD);
  const referrer = shortCredit(summary?.referrerMicrousd ?? REFERRAL_REFERRER_MICROUSD);
  const cap = shortCredit(summary?.monthlyCapMicrousd ?? REFERRAL_MONTHLY_CAP_MICROUSD);
  const mailto = summary
    ? `mailto:?subject=${encodeURIComponent(`${friend} of AI credit on Matrix`)}&body=${encodeURIComponent(`Get your own agent computer: ${summary.link}`)}`
    : undefined;
  const pendingValue = slow ? <span className="growth-referral-placeholder" aria-hidden="true" /> : null;

  return (
    <section className="growth-referral ph-no-capture" aria-labelledby={titleId} data-testid="growth-referral-row">
      <header>
        <h3 id={titleId}>Give {friend}, get {referrer}</h3>
        <p>Up to {cap} a month.</p>
      </header>
      <div className="growth-referral-card">
        <p>They get {friend} when their computer is ready. You get {referrer} after their first task.</p>
        <div className="growth-referral-link">
          <Input tone="studio" aria-label="Referral link" readOnly value={summary?.link ?? ""} />
          <Button tone="studio" size="sm" variant="outline" disabled={!summary} onClick={() => {
            if (!summary || !navigator.clipboard) {
              setCopyState("unavailable");
              return;
            }
            void navigator.clipboard.writeText(summary.link).then(
              () => setCopyState("copied"),
              () => setCopyState("unavailable"),
            );
          }}><Copy size={14} aria-hidden="true" />{copyState === "copied" ? "Copied" : "Copy"}</Button>
          <Button tone="studio" size="sm" variant="ghost" disabled={!mailto} onClick={() => { if (mailto) window.location.href = mailto; }}>
            <Mail size={14} aria-hidden="true" />Email
          </Button>
        </div>
        {copyState === "unavailable" && <p role="status">Copy the link from the field.</p>}
        <dl className="growth-referral-counts" aria-label="Referral activity">
          <div><dt>Invited</dt><dd>{summary?.invited ?? pendingValue}</dd></div>
          <div><dt>Joined</dt><dd>{summary?.joined ?? pendingValue}</dd></div>
          <div><dt>Earned</dt><dd>{summary ? formatUsd(summary.earnedMicrousd) : pendingValue}</dd></div>
        </dl>
      </div>
    </section>
  );
}

