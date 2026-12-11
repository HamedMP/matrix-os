"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { formatHoldRemaining, type HoldClaimRequest, type HoldClaimResponse, type HoldView } from "@matrix-os/contracts/growth";
import { Button } from "../Button.js";
import { RecipeRabbit } from "../chat-agents/RecipeRabbit.js";
import { GrowthClientError, type GrowthClient } from "./growth-client.js";
import { useOnline } from "./use-online.js";

/**
 * 81.2 "Waitlist · you're in" (Figma `3209:183623`, spec 2793 R-WL-6, R-WL-7).
 * The countdown runs from the server's `expiresAt`, so it keeps going offline.
 * Claim is not optimistic: the platform's answer is the truth, then the host
 * starts the free provisioning (L4.3). Expired or refused shows "Join again".
 */
export interface ClaimHoldCardProps {
  client: GrowthClient;
  hold: HoldView;
  /** How to address the hold: the email link's token, or the owner's region in-app. */
  claim: HoldClaimRequest;
  /** Starts the existing free provisioning and hands over to L4.3. */
  onClaimed: (result: HoldClaimResponse) => void;
  onJoinAgain?: () => void;
  /** "Join again" in flight, and its failure (from the host's join). */
  joiningAgain?: boolean;
  joinAgainError?: string | null;
  /** Tests inject a clock. */
  now?: () => number;
}

const TICK_MS = 30_000;

const styles = {
  card: {
    width: "100%", maxWidth: 400, boxSizing: "border-box", padding: 24, display: "flex", flexDirection: "column",
    alignItems: "center", gap: 14, textAlign: "center", background: "var(--matrix-card)",
    color: "var(--matrix-card-fg, var(--matrix-fg))", border: "1px solid var(--matrix-border)",
    borderRadius: "var(--matrix-radius-lg)", fontFamily: "var(--matrix-font-sans)",
  },
  title: { margin: 0, fontSize: "1.125rem", fontWeight: 600 },
  lead: { margin: 0, fontSize: "0.875rem", lineHeight: 1.45, opacity: 0.8 },
  timer: {
    width: "100%", boxSizing: "border-box", display: "flex", justifyContent: "space-between", alignItems: "center",
    padding: "10px 12px", borderRadius: "var(--matrix-radius-md)", background: "var(--matrix-muted)",
    fontSize: "0.8125rem",
  },
  fine: { margin: 0, fontSize: "0.75rem", opacity: 0.6 },
  error: { margin: 0, fontSize: "0.8125rem", color: "var(--matrix-destructive)" },
} satisfies Record<string, CSSProperties>;

function useNow(now: () => number): number {
  const [value, setValue] = useState(now);
  useEffect(() => {
    const timer = setInterval(() => setValue(now()), TICK_MS);
    return () => clearInterval(timer);
  }, [now]);
  return value;
}

/** Server minus device time when the hold was read, so a device clock that is off never ends a hold early or late. */
function useServerOffset(serverNow: string | undefined, now: () => number): number {
  const [offset, setOffset] = useState(() => (serverNow && Number.isFinite(Date.parse(serverNow)) ? Date.parse(serverNow) - now() : 0));
  const [seen, setSeen] = useState(serverNow);
  if (seen !== serverNow) {
    setSeen(serverNow);
    setOffset(serverNow && Number.isFinite(Date.parse(serverNow)) ? Date.parse(serverNow) - now() : 0);
  }
  return offset;
}

function creditCopy(microusd: number | undefined): string {
  if (microusd === undefined || microusd <= 0) return "";
  const dollars = microusd / 1_000_000;
  return ` with $${Number.isInteger(dollars) ? dollars : dollars.toFixed(2)} of starter AI credit`;
}

const defaultNow = () => Date.now();

function ExpiredHold({ onJoinAgain, joiningAgain, joinAgainError }: { onJoinAgain: (() => void) | undefined; joiningAgain: boolean; joinAgainError: string | null }) {
  return (
    <section style={styles.card} data-testid="growth-claim-card">
      <RecipeRabbit id="matrix-claim" name="Matrix" category="productivity" size="medium" />
      <h2 style={styles.title}>This invite has expired</h2>
      <p style={styles.lead}>Your free computer went to the next person. Join again and you keep your old place in line.</p>
      {joinAgainError ? <p role="alert" style={styles.error}>{joinAgainError}</p> : null}
      {onJoinAgain ? <Button onClick={onJoinAgain} disabled={joiningAgain} aria-busy={joiningAgain} style={{ width: "100%" }}>{joiningAgain ? "Joining…" : "Join again"}</Button> : null}
    </section>
  );
}

function ClaimedHold({ onContinue, pending, online, failed }: {
  onContinue: () => void;
  pending: boolean;
  online: boolean;
  failed: boolean;
}) {
  return (
    <section style={styles.card} data-testid="growth-claim-card">
      <h2 style={styles.title}>You've claimed your free computer</h2>
      <p style={styles.lead}>We're setting it up now.</p>
      {failed ? <p role="alert" style={styles.error}>We couldn't continue setup just now. Try again.</p> : null}
      <Button onClick={onContinue} disabled={pending || !online} aria-busy={pending} style={{ width: "100%" }}>
        {!online ? "Reconnect to continue" : pending ? "Checking…" : "Continue setup"}
      </Button>
    </section>
  );
}

function sleepDuration(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return [hours && `${hours} hour${hours === 1 ? "" : "s"}`, remainder && `${remainder} minute${remainder === 1 ? "" : "s"}`]
    .filter(Boolean).join(" ");
}

export function ClaimHoldCard({ client, hold, claim, onClaimed, onJoinAgain, joiningAgain = false, joinAgainError = null, now = defaultNow }: ClaimHoldCardProps) {
  const offset = useServerOffset(hold.serverNow, now);
  const current = useNow(now) + offset;
  const [pending, setPending] = useState(false);
  const [refused, setRefused] = useState<"expired" | "used" | "error" | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    // StrictMode replays setup and cleanup: set it on every setup.
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const expired = refused === "expired" || hold.state === "expired"
    || (hold.state === "held" && Date.parse(hold.expiresAt) <= current);
  const online = useOnline();

  async function onClaim() {
    if (pending || !online) return;
    setPending(true);
    setRefused(null);
    try {
      const result = await client.claimHold(claim);
      if (mounted.current) onClaimed(result);
    } catch (error: unknown) {
      if (!mounted.current) return;
      if (error instanceof GrowthClientError && error.code === "hold_used") {
        setRefused("used");
        return;
      }
      const noHold = error instanceof GrowthClientError
        && (error.code === "hold_expired" || error.code === "not_found");
      setRefused(noHold ? "expired" : "error");
    } finally {
      if (mounted.current) setPending(false);
    }
  }

  if (hold.state === "used" || refused === "used") {
    return <section style={styles.card} data-testid="growth-claim-card"><h2 style={styles.title}>Your free computer is ready</h2></section>;
  }
  if (expired) return <ExpiredHold onJoinAgain={onJoinAgain} joiningAgain={joiningAgain} joinAgainError={joinAgainError} />;

  if (hold.state === "claimed") {
    return (
      <ClaimedHold
        onContinue={() => { void onClaim(); }}
        pending={pending}
        online={online}
        failed={refused === "error"}
      />
    );
  }

  return (
    <section style={styles.card} data-testid="growth-claim-card">
      <RecipeRabbit id="matrix-claim" name="Matrix" category="productivity" state="success" size="medium" />
      <h2 style={styles.title}>You're in. Your free computer is ready</h2>
      <p style={styles.lead}>
        We held a free Matrix cloud computer for you in {hold.region.label}{creditCopy(hold.starterCreditMicrousd)}.
      </p>
      <div style={styles.timer} role="timer" aria-live="off">
        <strong>Held for you for {formatHoldRemaining(hold.expiresAt, current)}</strong>
        <span style={{ opacity: 0.6 }}>then it goes to the next person</span>
      </div>
      {refused === "error" ? <p role="alert" style={styles.error}>We couldn't claim it just now. Try again.</p> : null}
      <Button onClick={() => { void onClaim(); }} disabled={pending || !online} aria-busy={pending} style={{ width: "100%" }}>
        {!online ? "Reconnect to claim" : pending ? "Claiming…" : "Claim my computer"}
      </Button>
      {hold.sleepAfterMinutes ? (
        <p style={styles.fine}>
          Free computers sleep after {sleepDuration(hold.sleepAfterMinutes)} idle and wake in about 20 seconds.
        </p>
      ) : null}
    </section>
  );
}
