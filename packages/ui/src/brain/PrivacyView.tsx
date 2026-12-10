import { useEffect, useState } from "react";
import { ArrowRight, Monitor, Plug, ShieldCheck, Sparkles } from "lucide-react";
import { brainErrorCopy, type BrainPrivacyFacts } from "@matrix-os/contracts/brain";
import { privacyFactSections, privacyLines } from "./privacy-lines.js";

export interface PrivacyViewProps {
  loadFacts(): Promise<BrainPrivacyFacts>;
  layout?: "flow";
}

type Load = { status: "loading" } | { status: "error"; code: unknown } | { status: "ready"; facts: BrainPrivacyFacts };

function PrivacyFlow({ facts }: { facts: BrainPrivacyFacts }) {
  const { sources, computer, model } = privacyFactSections(facts);
  return (
    <div className="her-privacy-flow">
      <article className="her-card">
        <h2><Plug size={16} aria-hidden="true" /> Your sources</h2>
        {sources.map(line => <p key={line}>{line}</p>)}
      </article>
      <ArrowRight className="her-privacy-arrow" aria-hidden="true" />
      <article className="her-card her-privacy-computer">
        <h2><Monitor size={16} aria-hidden="true" /> Your Matrix computer</h2>
        {computer.map(line => <p key={line}>{line}</p>)}
      </article>
      <ArrowRight className="her-privacy-arrow" aria-hidden="true" />
      <article className="her-card">
        <h2><Sparkles size={16} aria-hidden="true" /> Your AI model</h2>
        {model.map(line => <p key={line}>{line}</p>)}
      </article>
    </div>
  );
}

/** Processing on your computer (Figma C9 3166:114509), from `GET /api/brain/privacy`. */
export function PrivacyView({ loadFacts, layout }: PrivacyViewProps) {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  useEffect(() => {
    let cancelled = false;
    loadFacts()
      .then((facts) => { if (!cancelled) setLoad({ status: "ready", facts }); })
      .catch((error: unknown) => { if (!cancelled) setLoad({ status: "error", code: (error as { code?: unknown } | null)?.code }); });
    return () => { cancelled = true; };
  }, [loadFacts]);
  return (
    <section className={layout ? "her-privacy" : "mxb-privacy"} aria-label={layout ? "Where your life is processed" : "Privacy"}>
      {layout ? <h1 className="her-title" tabIndex={-1}>Where your life is processed</h1> : <header className="mxb-privacy__header">
        <ShieldCheck size={18} aria-hidden="true" />
        <h2 className="mxb-privacy__title">Processing on your computer</h2>
      </header>}
      {load.status === "loading" && <div aria-busy="true" />}
      {load.status === "error" && <p className="mxb-privacy__error" role="alert">{brainErrorCopy(load.code)}</p>}
      {load.status === "ready" && (layout ? <PrivacyFlow facts={load.facts} /> : (
        <ul className="mxb-privacy__list">
          {privacyLines(load.facts).map((line) => <li key={line}>{line}</li>)}
        </ul>
      ))}
    </section>
  );
}
