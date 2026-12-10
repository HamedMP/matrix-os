"use client";

import { useState } from "react";
import {
  enrollmentDecisionBody,
  formatPairingCode,
  MATRIX_NETWORK_CONSENT,
  needsNetworkConsent,
  networkConsentRequired,
  normalizePairingCode,
  OWN_TAILSCALE_HINT,
  pairingSummary,
  type EnrollmentLookup,
} from "@matrix-os/contracts/mobile";

import { Button } from "@/components/ui/button";
import { BackGlyph } from "../m/icons";
import { useShellAuthIdentity } from "@/lib/shell-auth-identity";
import { decideEnrollment, lookupEnrollment, pairingFailureMessage } from "./web-mobile-pairing";

type Step =
  | { kind: "code" }
  | { kind: "review"; code: string; lookup: EnrollmentLookup }
  | { kind: "done"; hostname: string; approved: boolean };

const INSTALL_LINE = "curl -fsSL https://get.matrix-os.com | sh -s -- --join";

type Settled<T> = { ok: true; value: T } | { ok: false; failure: unknown };

/** Runs a pairing request and reports its outcome as a value, so the screen never throws. */
async function settle<T>(label: string, task: () => Promise<T>): Promise<Settled<T>> {
  try {
    return { ok: true, value: await task() };
  } catch (failure: unknown) {
    console.warn(`[web-mobile] pairing ${label} failed`, failure instanceof Error ? failure.name : typeof failure);
    return { ok: false, failure };
  }
}

async function shareInstallLine(): Promise<void> {
  try {
    if (navigator.share) await navigator.share({ text: INSTALL_LINE });
    else await navigator.clipboard.writeText(INSTALL_LINE);
  } catch (failure: unknown) {
    // A dismissed share sheet is not an error worth showing.
    console.warn("[web-mobile] install link not shared", failure instanceof Error ? failure.name : typeof failure);
  }
}

/** M19 Pair a computer on Web Mobile (`3383:236649`): enter the code (M19.1), then Approve or Deny (M19.2). */
export function PairComputer({ onBack }: { onBack: () => void }) {
  const { getToken } = useShellAuthIdentity();
  const [step, setStep] = useState<Step>({ kind: "code" });
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Unchecked on every review: a managed-network key needs the owner's explicit consent (WS-15).
  const [consented, setConsented] = useState(false);
  const code = normalizePairingCode(typed);

  const lookUp = async () => {
    if (!code) return;
    setBusy(true);
    setError(null);
    const result = await settle("lookup", async () => lookupEnrollment(window.location.origin, code, await getToken()));
    setBusy(false);
    if (result.ok) {
      setConsented(false);
      setStep({ kind: "review", code, lookup: result.value });
    }
    else setError(pairingFailureMessage(result.failure, "lookup"));
  };

  const decide = async (current: Extract<Step, { kind: "review" }>, decision: "approve" | "deny") => {
    setBusy(true);
    setError(null);
    const result = await settle(decision, async () => decideEnrollment(window.location.origin, decision, enrollmentDecisionBody(current.code, decision, current.lookup, consented), await getToken()));
    setBusy(false);
    if (result.ok) setStep({ kind: "done", hostname: current.lookup.hostname, approved: decision === "approve" });
    else setError(pairingFailureMessage(result.failure, decision));
  };


  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-6 pt-[max(env(safe-area-inset-top),8px)]" data-testid="web-pair-computer">
      <div className="flex items-center">
        <button type="button" aria-label="Back" onClick={onBack} className="-ml-2 flex size-11 items-center justify-center">
          <BackGlyph className="size-5" aria-hidden />
        </button>
        <h1 className="flex-1 pr-9 text-center text-base font-semibold">{step.kind === "review" ? "Approve computer" : "Add a computer"}</h1>
      </div>
      {error ? <p role="alert" className="mt-3 rounded-[10px] border border-destructive px-3 py-2 text-sm">{error}</p> : null}

      {step.kind === "code" ? (
        <>
          <section className="mt-4 rounded-[14px] border border-border p-4">
            <label htmlFor="pairing-code" className="text-sm font-medium">Enter the code from <code>matrix join</code></label>
            <input
              id="pairing-code"
              aria-label="Pairing code"
              inputMode="text"
              autoCapitalize="characters"
              autoComplete="one-time-code"
              value={typed}
              maxLength={9}
              placeholder="K7M4-P9Q2"
              onChange={(event) => setTyped(formatPairingCode(event.target.value.replace(/[^a-z0-9]/gi, "").toUpperCase().slice(0, 8)))}
              className="mt-2 h-12 w-full rounded-[10px] border border-border bg-secondary px-3 font-mono text-lg tracking-widest"
            />
            <Button className="mt-3 min-h-11 w-full" disabled={!code || busy} onClick={() => void lookUp()}>Continue</Button>
          </section>
          <section className="mt-4 rounded-[14px] border border-border bg-secondary/40 p-4">
            <p className="text-sm font-medium">Need the installer?</p>
            <p className="text-xs text-muted-foreground">Run this on the computer to get a code.</p>
            <Button variant="outline" className="mt-3 min-h-11 w-full" onClick={() => void shareInstallLine()}>Share link</Button>
          </section>
        </>
      ) : null}

      {step.kind === "review" ? (
        <>
          <div className="mt-4">
            <p className="text-lg font-semibold">{`Pair ${step.lookup.hostname}?`}</p>
            <span className="mt-1 inline-block rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs text-emerald-700 dark:text-emerald-300">{`${formatPairingCode(step.code)} · verified`}</span>
          </div>
          <dl className="mt-4 divide-y divide-border rounded-[14px] border border-border">
            {pairingSummary(step.lookup).map((row) => (
              <div key={row.label} className="px-4 py-2">
                <dt className="text-xs text-muted-foreground">{row.label}</dt>
                <dd className="text-sm font-medium">{row.value}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 rounded-[10px] bg-secondary/60 px-3 py-2 text-xs text-muted-foreground">{step.lookup.nonRoot ? "No root. Revoke anytime." : "Runs as root. Revoke anytime."}</p>
          {needsNetworkConsent(step.lookup) ? (
            <label className="mt-3 flex min-h-11 items-start gap-3 rounded-[10px] border border-border px-3 py-2 text-sm">
              <input type="checkbox" className="mt-1 size-4" checked={consented} onChange={(event) => setConsented(event.target.checked)} />
              <span className="flex flex-col">
                <span>{MATRIX_NETWORK_CONSENT}</span>
                {networkConsentRequired(step.lookup) ? null : <span className="text-xs text-muted-foreground">{OWN_TAILSCALE_HINT}</span>}
              </span>
            </label>
          ) : null}
          <Button className="mt-4 min-h-11 w-full" disabled={busy || (networkConsentRequired(step.lookup) && !consented)} onClick={() => void decide(step, "approve")}>Approve</Button>
          <Button variant="outline" className="mt-2 min-h-11 w-full border-destructive text-destructive" disabled={busy} onClick={() => void decide(step, "deny")}>Deny</Button>
        </>
      ) : null}

      {step.kind === "done" ? (
        <div className="mt-8 text-center">
          <p className="text-lg font-semibold">{step.approved ? `${step.hostname} is approved` : `${step.hostname} was not paired`}</p>
          <p className="mt-1 text-sm text-muted-foreground">
            {step.approved ? "It finishes setting up on its own and shows in Studio when it is ready." : "Nothing was added. You can pair it later with a new code."}
          </p>
          <Button variant="outline" className="mt-4 min-h-11" onClick={onBack}>Done</Button>
        </div>
      ) : null}
    </div>
  );
}
