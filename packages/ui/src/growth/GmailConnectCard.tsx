"use client";

import { useId } from "react";
import type { GmailAccessView } from "@matrix-os/contracts/growth";
import { Button } from "../Button.js";
import { GmailLimitedBeta } from "./GmailLimitedBeta.js";
import "./gmail-chat.css";

const gmailMark = new URL("./gmail-chat-mark.svg", import.meta.url).href;

/**
 * 81.14 "Gmail in Chat · connect and consent" (spec 2793 R-GM-4): Chat asks
 * for Gmail from the request that needs it. The first grant is read-only;
 * drafting asks for a second grant later. While Gmail is not open to the
 * owner the card is the limited-beta state, never an OAuth error.
 */
export interface GmailConnectCardProps {
  access: GmailAccessView;
  /** What the request needs Gmail for, e.g. "read your inbox". */
  purpose: string;
  onConnect: () => void;
  onDismiss?: () => void;
  onNotify?: () => void;
}

export function GmailConnectCard({ access, purpose, onConnect, onDismiss, onNotify }: GmailConnectCardProps) {
  const titleId = useId();
  if (access.state === "limited_beta") return <GmailLimitedBeta {...(onNotify ? { onNotify } : {})}/>;
  const purposeText = purpose.trim().slice(0, 80) || "read your inbox";
  return (
    <section className="growth-gmail-card ph-no-capture" aria-labelledby={titleId} data-testid="growth-gmail-connect">
      <h3 id={titleId}><img src={gmailMark} alt="" width={18} height={18} />Connect Gmail to {purposeText}</h3>
      <p>Read only. Matrix asks again before drafting or sending email.</p>
      <div className="growth-gmail-actions">
        <Button tone="studio" size="sm" onClick={onConnect}>Connect Gmail</Button>
        {onDismiss && <Button tone="studio" size="sm" variant="ghost" onClick={onDismiss}>Not now</Button>}
      </div>
      {access.verifiedLine && <p>Matrix OS passed Google's restricted-scope verification</p>}
    </section>
  );
}
