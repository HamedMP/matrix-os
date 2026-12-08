"use client";

import type { CSSProperties } from "react";
import { Mail } from "lucide-react";
import type { GmailAccessView } from "@matrix-os/contracts/growth";
import { Button } from "../Button.js";
import { GmailLimitedBeta } from "./GmailLimitedBeta.js";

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
  onNotify?: () => void;
}

const styles = {
  card: {
    width: "100%", maxWidth: 420, boxSizing: "border-box", padding: 16, display: "flex", flexDirection: "column", gap: 10,
    background: "var(--matrix-card)", color: "var(--matrix-card-fg, var(--matrix-fg))", border: "1px solid var(--matrix-border)",
    borderRadius: "var(--matrix-radius-lg)", fontFamily: "var(--matrix-font-sans)",
  },
  title: { margin: 0, fontSize: "1rem", fontWeight: 600, display: "flex", alignItems: "center", gap: 8 },
  lead: { margin: 0, fontSize: "0.875rem", lineHeight: 1.45, opacity: 0.8 },
  fine: { margin: 0, fontSize: "0.75rem", opacity: 0.6 },
} satisfies Record<string, CSSProperties>;

export function GmailConnectCard({ access, purpose, onConnect, onNotify }: GmailConnectCardProps) {
  if (access.state === "limited_beta") return <GmailLimitedBeta {...(onNotify ? { onNotify } : {})}/>;
  const purposeText = purpose.trim().slice(0, 80) || "read your inbox";
  return (
    <section style={styles.card} aria-labelledby="matrix-gmail-connect-title" data-testid="growth-gmail-connect">
      <h3 id="matrix-gmail-connect-title" style={styles.title}><Mail size={16} aria-hidden="true"/>Connect Gmail to {purposeText}</h3>
      <p style={styles.lead}>Matrix asks for read only access first. It can read and search your mail but cannot change or send anything. Drafting replies asks you again.</p>
      <Button onClick={onConnect}>Connect Gmail</Button>
      {access.verifiedLine ? <p style={styles.fine}>Matrix OS passed Google's restricted-scope verification</p> : null}
    </section>
  );
}
