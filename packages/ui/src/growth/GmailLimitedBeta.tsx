"use client";

import { useState, type CSSProperties } from "react";
import { Mail } from "lucide-react";
import { Button } from "../Button.js";

/**
 * "Gmail is in limited beta" (spec 2793 R-GM-2, Figma 81.14 beta state), used
 * by Connect apps, C3 and Chat while Gmail is not open to this owner. It never
 * shows an OAuth error; the host decides with `deriveGmailAccess`.
 */
export interface GmailLimitedBetaProps {
  /** Optional: remember that the owner wants Gmail when it opens. */
  onNotify?: () => void;
}

const styles = {
  card: {
    width: "100%", maxWidth: 400, boxSizing: "border-box", padding: 20, display: "flex", flexDirection: "column",
    alignItems: "flex-start", gap: 10, background: "var(--matrix-card)", color: "var(--matrix-card-fg, var(--matrix-fg))",
    border: "1px solid var(--matrix-border)", borderRadius: "var(--matrix-radius-lg)", fontFamily: "var(--matrix-font-sans)",
  },
  title: { margin: 0, fontSize: "1rem", fontWeight: 600, display: "flex", alignItems: "center", gap: 8 },
  lead: { margin: 0, fontSize: "0.875rem", lineHeight: 1.45, opacity: 0.8 },
} satisfies Record<string, CSSProperties>;

export function GmailLimitedBeta({ onNotify }: GmailLimitedBetaProps) {
  const [asked, setAsked] = useState(false);
  return (
    <section style={styles.card} aria-labelledby="matrix-gmail-beta-title" data-testid="growth-gmail-limited-beta">
      <h3 id="matrix-gmail-beta-title" style={styles.title}><Mail size={16} aria-hidden="true"/>Gmail is in limited beta</h3>
      <p style={styles.lead}>We're opening Gmail to more people soon. Your other apps work now.</p>
      {onNotify && !asked ? <Button onClick={() => { setAsked(true); onNotify(); }}>Tell me when it's ready</Button> : null}
      {asked ? <p style={styles.lead} role="status">We'll let you know.</p> : null}
    </section>
  );
}
