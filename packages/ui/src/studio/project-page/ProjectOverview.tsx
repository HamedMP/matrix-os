import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, GitBranch } from "lucide-react";
import type { StudioCheckout } from "@matrix-os/contracts/studio";
import { Button } from "../../Button.js";
import type { StudioProjectCheckoutOccurrence } from "./project-page-host.js";
import { useProjectTerminalClaim } from "./project-terminal-claim.js";

type StartTerminal = NonNullable<StudioProjectCheckoutOccurrence["startTerminal"]>;

function CheckoutTerminal({ checkout, startTerminal, occurrenceSignal, catalogKey, catalogSignal }: {
  checkout: StudioCheckout;
  startTerminal: StartTerminal;
  occurrenceSignal: AbortSignal;
  catalogKey: string;
  catalogSignal: AbortSignal;
}) {
  const { key, pending, claim } = useProjectTerminalClaim(occurrenceSignal, catalogKey, checkout);
  const scope = useMemo(() => ({ key, occurrenceSignal, catalogSignal }), [key, occurrenceSignal, catalogSignal]);
  const observer = useRef<AbortController | null>(null);
  const [failure, setFailure] = useState<typeof scope | null>(null);

  useLayoutEffect(() => {
    const lifetime = new AbortController();
    observer.current = lifetime;
    return () => { lifetime.abort(); observer.current = null; };
  }, [scope]);

  async function start() {
    const viewing = observer.current?.signal;
    const signal = AbortSignal.any([scope.occurrenceSignal, scope.catalogSignal]);
    if (!viewing || viewing.aborted || signal.aborted) return;
    const release = claim();
    if (!release) return;
    setFailure(null);
    try {
      signal.throwIfAborted();
      await startTerminal(checkout, signal);
    } catch (error: unknown) {
      if (signal.aborted || viewing.aborted) return;
      console.warn("[studio] Project terminal launch failed:", error instanceof Error ? error.name : "UnknownError");
      setFailure(scope);
    } finally {
      release();
    }
  }

  return <div className="st-project-overview-actions">
    <Button size="sm" tone="studio" variant="primary" disabled={pending} onClick={() => { void start(); }}>
      {pending ? "Starting terminal…" : "New terminal"}
    </Button>
    {failure === scope ? <p className="st-project-overview-error" role="alert">Couldn’t start a terminal for this checkout.</p> : null}
  </div>;
}

export function ProjectOverview({ checkout, computerName, occurrence, catalogKey, catalogSignal, active }: {
  checkout: StudioCheckout;
  computerName: string;
  occurrence: StudioProjectCheckoutOccurrence;
  catalogKey: string;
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
        occurrenceSignal={occurrence.signal} catalogKey={catalogKey} catalogSignal={catalogSignal} /> : null}
    </section>
  </div>;
}
