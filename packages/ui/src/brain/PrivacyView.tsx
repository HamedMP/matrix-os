import { useEffect, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { brainErrorCopy, type BrainPrivacyFacts } from "@matrix-os/contracts/brain";
import { privacyLines } from "./privacy-lines.js";

export interface PrivacyViewProps {
  loadFacts(): Promise<BrainPrivacyFacts>;
}

type Load = { status: "loading" } | { status: "error"; code: unknown } | { status: "ready"; facts: BrainPrivacyFacts };

/** Processing on your computer (Figma C9 3166:114509), from `GET /api/brain/privacy`. */
export function PrivacyView({ loadFacts }: PrivacyViewProps) {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  useEffect(() => {
    let cancelled = false;
    loadFacts()
      .then((facts) => { if (!cancelled) setLoad({ status: "ready", facts }); })
      .catch((error: unknown) => { if (!cancelled) setLoad({ status: "error", code: (error as { code?: unknown } | null)?.code }); });
    return () => { cancelled = true; };
  }, [loadFacts]);
  return (
    <section className="mxb-privacy" aria-label="Privacy">
      <header className="mxb-privacy__header">
        <ShieldCheck size={18} aria-hidden="true" />
        <h2 className="mxb-privacy__title">Processing on your computer</h2>
      </header>
      {load.status === "loading" && <div aria-busy="true" />}
      {load.status === "error" && <p className="mxb-privacy__error" role="alert">{brainErrorCopy(load.code)}</p>}
      {load.status === "ready" && (
        <ul className="mxb-privacy__list">
          {privacyLines(load.facts).map((line) => <li key={line}>{line}</li>)}
        </ul>
      )}
    </section>
  );
}
