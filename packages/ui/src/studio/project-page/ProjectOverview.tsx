import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, GitBranch } from "lucide-react";
import type { StudioCheckout } from "@matrix-os/contracts/studio";
import { Button } from "../../Button.js";
import type { StudioProjectCheckoutOccurrence } from "./project-page-host.js";

type StartTerminal = NonNullable<StudioProjectCheckoutOccurrence["startTerminal"]>;

function CheckoutTerminal({ checkout, startTerminal, occurrenceSignal, catalogSignal }: {
  checkout: StudioCheckout;
  startTerminal: StartTerminal;
  occurrenceSignal: AbortSignal;
  catalogSignal: AbortSignal;
}) {
  const target = useMemo(() => ({ checkout, startTerminal, occurrenceSignal, catalogSignal }), [checkout, startTerminal, occurrenceSignal, catalogSignal]);
  const launch = useRef<{ signal: AbortSignal; pending: boolean } | null>(null);
  const [attempt, setAttempt] = useState<{ target: typeof target; status: "starting" | "failed" } | null>(null);
  const status = attempt?.target === target ? attempt.status : null;

  useLayoutEffect(() => {
    const lifetime = new AbortController();
    launch.current = { signal: AbortSignal.any([lifetime.signal, target.occurrenceSignal, target.catalogSignal]), pending: false };
    return () => { lifetime.abort(); launch.current = null; };
  }, [target]);

  async function start() {
    const current = launch.current;
    if (!current || current.pending || current.signal.aborted) return;
    current.pending = true;
    setAttempt({ target, status: "starting" });
    try {
      await target.startTerminal(target.checkout, current.signal);
      if (!current.signal.aborted) setAttempt(null);
    } catch (error: unknown) {
      if (current.signal.aborted) return;
      console.warn("[studio] Project terminal launch failed:", error instanceof Error ? error.name : "UnknownError");
      setAttempt({ target, status: "failed" });
    } finally {
      current.pending = false;
    }
  }

  return <div className="st-project-overview-actions">
    <Button size="sm" tone="studio" variant="primary" disabled={status === "starting"} onClick={() => { void start(); }}>
      {status === "starting" ? "Starting terminal…" : "New terminal"}
    </Button>
    {status === "failed" ? <p className="st-project-overview-error" role="alert">Couldn’t start a terminal for this checkout.</p> : null}
  </div>;
}

export function ProjectOverview({ checkout, computerName, occurrence, catalogSignal, active }: {
  checkout: StudioCheckout;
  computerName: string;
  occurrence: StudioProjectCheckoutOccurrence;
  catalogSignal: AbortSignal;
  active: boolean;
}) {
  const heading = useId();
  const { branch } = checkout.git;
  return <div className="st-project-overview" role="tabpanel" aria-label="Overview">
    <section className="st-project-overview-card" aria-labelledby={heading}>
      <Check className="st-project-overview-verified" size={16} aria-hidden />
      <div className="st-project-overview-facts">
        <h2 id={heading}>Opened on {computerName}</h2>
        <code className="st-project-overview-path">{checkout.path.startsWith("/") ? checkout.path : `~/${checkout.path}`}</code>
        {branch ? <dl className="st-project-overview-branch">
          <dt>Branch</dt><dd><GitBranch aria-hidden size={14} />{branch}</dd>
        </dl> : null}
      </div>
      {active && occurrence.startTerminal ? <CheckoutTerminal checkout={checkout} startTerminal={occurrence.startTerminal}
        occurrenceSignal={occurrence.signal} catalogSignal={catalogSignal} /> : null}
    </section>
  </div>;
}
