"use client";

import { useState } from "react";
import { formatPairingCode, normalizePairingCode, pairingSummary, type EnrollmentLookup } from "@matrix-os/contracts/mobile";

import { Button } from "@/components/ui/button";
import { BackGlyph } from "../m/icons";
import { PairingRequestError, decideEnrollment, lookupEnrollment } from "./web-mobile-pairing";

type Step =
  | { kind: "code" }
  | { kind: "review"; code: string; lookup: EnrollmentLookup }
  | { kind: "done"; hostname: string; approved: boolean };

const INSTALL_LINE = "curl -fsSL https://get.matrix-os.com | sh -s -- --join";

/** M19 Pair a computer on Web Mobile (`3383:236649`): enter the code (M19.1), then Approve or Deny (M19.2). */
export function PairComputer({ onBack }: { onBack: () => void }) {
  const [step, setStep] = useState<Step>({ kind: "code" });
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const code = normalizePairingCode(typed);
  const origin = window.location.origin;

  const lookUp = async () => {
    if (!code) return;
    setBusy(true);
    setError(null);
    try {
      setStep({ kind: "review", code, lookup: await lookupEnrollment(origin, code) });
    } catch (failure: unknown) {
      console.warn("[web-mobile] pairing lookup failed", failure instanceof Error ? failure.name : typeof failure);
      setError(failure instanceof PairingRequestError && failure.reason === "not_found"
        ? "Couldn't find that code. Check it on the computer and try again."
        : "Couldn't check that code right now. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const decide = async (current: Extract<Step, { kind: "review" }>, decision: "approve" | "deny") => {
    setBusy(true);
    setError(null);
    try {
      await decideEnrollment(origin, current.code, decision);
      setStep({ kind: "done", hostname: current.lookup.hostname, approved: decision === "approve" });
    } catch (failure: unknown) {
      console.warn("[web-mobile] pairing decision failed", failure instanceof Error ? failure.name : typeof failure);
      setError(decision === "approve" ? "Couldn't approve. Try again." : "Couldn't deny. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const share = async () => {
    try {
      if (navigator.share) await navigator.share({ text: INSTALL_LINE });
      else await navigator.clipboard.writeText(INSTALL_LINE);
    } catch (failure: unknown) {
      // A dismissed share sheet is not an error worth showing.
      console.warn("[web-mobile] install link not shared", failure instanceof Error ? failure.name : typeof failure);
    }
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
            <Button variant="outline" className="mt-3 min-h-11 w-full" onClick={() => void share()}>Share link</Button>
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
          <Button className="mt-4 min-h-11 w-full" disabled={busy} onClick={() => void decide(step, "approve")}>Approve</Button>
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
