import { useEffect, useState } from "react";
import { brainErrorCopy, type BrainSource, type BrainSourceKind, type BrainSourceScopes, type BrainSourcesProgress } from "@matrix-os/contracts/brain";
import { SourceConsent, SOURCE_NAMES } from "../brain/sources/SourceConsent.js";
import { SourcesRequestError, type BrainSourcesClient } from "../brain/sources/sources-client.js";
import type { OnboardingClient } from "./onboarding-client.js";
import { learnedDetail, learnedLabel, useLearnedEntities } from "./LearnedSources.js";

const otherSources = [["users", "Contacts"], ["notion", "Notion"], ["slack", "Slack"], ["github", "GitHub"], ["credit-card", "Receipts and bills"]] as const;
const readingStatus: Record<BrainSource["status"], string> = {
  complete: "Done", slow: "Slow", partial: "Partly read", queued: "Queued", running: "Reading", paused: "Paused",
  failed: "Needs attention", consent_required: "Needs consent", not_connected: "Not connected", forgetting: "Forgetting", forget_pending: "Forgetting soon",
};

export function PickSources({ client, disabled, onContinue, onSkip }: {
  client?: BrainSourcesClient; disabled: boolean; onContinue(): void; onSkip(): void;
}) {
  const [selected, setSelected] = useState<BrainSourceKind>("gmail");
  const [sources, setSources] = useState<BrainSource[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setSources([]);
    setError("");
    client?.list().then(result => { if (active) setSources(result.sources); }).catch((failure: unknown) => {
      if (active) setError(brainErrorCopy(failure instanceof SourcesRequestError ? failure.code : undefined));
    });
    return () => { active = false; };
  }, [client, retry]);
  const source = sources.find(entry => entry.kind === selected);
  const pending = busy || disabled;
  const save = async (scopes?: BrainSourceScopes) => {
    if (!client || !source || pending) return;
    setBusy(true);
    setError("");
    try {
      if (scopes && (!source.id || source.revision === null)) throw new SourcesRequestError(409, "conflict");
      const updated = scopes ? await client.updateConsent(source.id!, source.revision!, scopes) : await client.connect(source.kind);
      if (!updated.id || updated.status === "not_connected" || (scopes && (!updated.scopes || updated.status === "consent_required"))) {
        throw new SourcesRequestError(503, "unavailable");
      }
      setSources(result => result.map(entry => entry.kind === updated.kind ? updated : entry));
    } catch (failure: unknown) {
      setError(brainErrorCopy(failure instanceof SourcesRequestError ? failure.code : undefined));
    } finally { setBusy(false); }
  };
  const hasAccess = sources.some(entry => entry.scopes && !["consent_required", "forget_pending", "forgetting", "not_connected"].includes(entry.status));
  return <section className="her-source-stage">
    <h1>Which of these can I look at?</h1><p className="her-subtitle">Pick sources · add or forget anytime.</p>
    <div className="her-source-grid">
      <ul className="her-source-list" aria-label="Sources">
        {(["gmail", "calendar"] as const).map(kind => {
          const entry = sources.find(s => s.kind === kind);
          return <li key={kind}><button type="button" disabled={pending || !entry} aria-pressed={selected === kind} onClick={() => setSelected(kind)}>
            <span className={"her-source-icon is-" + kind} /><strong>{SOURCE_NAMES[kind]}</strong>
            <small>{!entry ? "Unavailable" : selected === kind ? "Reviewing" : entry.scopes ? readingStatus[entry.status] : "Add"}</small>
          </button></li>;
        })}
        {otherSources.map(([icon, label]) => <li key={icon}><button type="button" disabled><span className={"her-source-icon is-" + icon} /><strong>{label}</strong><small>Unavailable</small></button></li>)}
      </ul>
      <div>
        {source?.status === "not_connected" && <section className="her-source-card"><header>
          <span className={"her-source-icon is-" + selected} /><h2>{SOURCE_NAMES[selected]}</h2></header>
          <p>Connect an account to review what Brain can read.</p>
          <footer><button type="button" className="her-button her-button--primary" disabled={pending} onClick={() => void save()}>Connect {SOURCE_NAMES[selected]}</button>
            <button type="button" className="her-button" disabled={pending} onClick={hasAccess ? onContinue : onSkip}>Not now</button></footer></section>}
        {source && source.status !== "not_connected" && !source.status.startsWith("forget") && <SourceConsent key={source.kind + "/" + source.id + "/" + source.revision}
          source={source} busy={pending} onAllow={scopes => void save(scopes)} onCancel={hasAccess ? onContinue : onSkip} />}
        {source?.status.startsWith("forget") && <p role="status">Brain is forgetting this source.</p>}
        {error && <p role="alert">{error} <button type="button" className="her-button" disabled={pending} onClick={() => setRetry(n => n + 1)}>Retry</button></p>}
        {hasAccess ? <button type="button" className="her-button" disabled={pending} onClick={onContinue}>Continue</button>
          : (!source || source.status.startsWith("forget")) && <button type="button" className="her-button" disabled={pending} onClick={onSkip}>Continue without sources</button>}
      </div>
    </div>
  </section>;
}

export function SourceAnalysis({ client, busy, onReview }: { client: OnboardingClient; busy: boolean; onReview(): void }) {
  const { entities } = useLearnedEntities(client);
  const [progress, setProgress] = useState<BrainSourcesProgress | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const next = await client.analysisProgress?.();
        if (active) { setProgress(next ?? null); setFailed(false); }
        if (next && next.total > 0 && next.complete === next.total) return;
      } catch (error: unknown) {
        if (active) setFailed(true);
        console.debug("[brain] source progress unavailable:", error instanceof Error ? error.name : typeof error);
      }
      if (active) timer = setTimeout(() => void refresh(), 5000);
    };
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [client]);
  const rows = progress?.sources.filter(source => source.id && source.scopes && !source.status.startsWith("forget")) ?? [];
  return <section className="her-source-stage her-source-stage--analysis">
    <h1>Getting to know your life…</h1>
    <div className="her-analysis-grid">
      <section className="her-source-card"><h3>Reading</h3><ul className="her-analysis-list">
        {rows.map(source => <li key={source.kind} aria-label={SOURCE_NAMES[source.kind]}>
          <span className={"her-source-icon is-" + source.kind} /><strong>{SOURCE_NAMES[source.kind]}</strong>
          <progress aria-label={SOURCE_NAMES[source.kind] + " progress"} title={source.items.toLocaleString() + " read"} max={1} value={source.status === "complete" ? 1 : undefined} />
          <small>{readingStatus[source.status]}</small>
        </li>)}
      </ul><p className="her-analysis-summary">{progress ? `On your computer · ${progress.complete} of ${progress.total} done` : failed ? "Progress is unavailable. Checking again…" : "Checking source progress…"}</p></section>
      <section className="her-findings"><h3>Found so far</h3>
        <ul className="her-discoveries">{entities.length > 0 ? entities.slice(0, 5).map(entity => {
          const icon = { person: "users", subscription: "credit-card", important_date: "calendar-clock", recurring: "activity" }[entity.kind];
          return <li key={entity.id}><span className={"her-source-icon is-" + icon} /><div><strong>{learnedLabel(entity)}</strong><small>{learnedDetail(entity)}</small></div></li>;
        }) : rows.filter(row => row.discovered > 0).map(row =>
          <li key={row.kind}><span className={"her-source-icon is-" + row.kind} /><div><strong>{row.discovered.toLocaleString()} {row.discovered === 1 ? "discovery" : "discoveries"}</strong><small>From {SOURCE_NAMES[row.kind]}</small></div></li>)}</ul>
        {progress && !entities.length && !rows.some(row => row.discovered > 0) && <p>Nothing found yet.</p>}
      </section>
    </div>
    <div className="her-analysis-footer"><span className="her-thinking-status"><span className="her-thinking" aria-hidden="true" />
      {progress && progress.total > progress.complete ? "Reading sources…" : progress ? "Source review" : "Checking progress…"}</span>
      <button type="button" className="her-button" disabled={busy} onClick={onReview}>Review what I learned</button></div>
  </section>;
}
