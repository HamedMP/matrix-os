import { useCallback, useEffect, useRef, useState } from "react";
import { Calendar, Mail } from "lucide-react";
import { brainErrorCopy, type BrainSource, type BrainSourceKind, type BrainSourceScopes } from "@matrix-os/contracts/brain";
import { Dialog } from "../../Dialog.js";
import { SourcesRequestError, type BrainForgetPreview, type BrainSourcesClient } from "./sources-client.js";
import { GMAIL_SCOPES, SourceConsent, SOURCE_NAMES as NAMES } from "./SourceConsent.js";

const HOME: Record<BrainSourceKind, string> = { gmail: "Your mail stays in Gmail.", calendar: "Your events stay in Google Calendar." };

const STATUS: Record<BrainSource["status"], string> = {
  not_connected: "Not connected",
  consent_required: "Needs your consent",
  queued: "Waiting to start",
  running: "Reading",
  paused: "Paused",
  slow: "Reading slowly",
  partial: "Partly read",
  complete: "Up to date",
  failed: "Could not read",
  forget_pending: "Forgetting soon",
  forgetting: "Forgetting",
};


function meta(source: BrainSource): string {
  if (source.status === "forgetting" && source.error === "move_pending") {
    return "Forget is incomplete. Brain will retry when it can identify the moved note.";
  }
  const parts = [STATUS[source.status]];
  if (source.items > 0 || source.discovered > 0) parts.push(`${source.items.toLocaleString()} read · ${source.discovered.toLocaleString()} found`);
  return parts.join(" · ");
}

function forgetSummary(preview: BrainForgetPreview): string {
  const { counts } = preview;
  const parts = [
    `${counts.items.toLocaleString()} items`,
    `${counts.people.toLocaleString()} people`,
    `${counts.subscriptions.toLocaleString()} subscriptions`,
    `${counts.dates.toLocaleString()} dates`,
    `${counts.appRows.toLocaleString()} app entries`,
  ];
  if (counts.reminders > 0) parts.push(`${counts.reminders.toLocaleString()} reminders`);
  return parts.join(" · ");
}

type Forgetting = { client: BrainSourcesClient; source: BrainSource; preview: BrainForgetPreview | null; error: string | null } | null;
type Pending = { source: BrainSource; revision: number; undoUntil: number } | null;

/**
 * Settings → Brain sources (spec S-2/S-4, frames C3/C10/C11): status and progress, per-scope consent,
 * Forget with exact counts, Pause offered as the gentler option, and Undo for 5 s.
 */
export function SourcesPanel({ client, onPause }: { client: BrainSourcesClient; onPause?: () => void }) {
  const [sources, setSources] = useState<BrainSource[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [forgetting, setForgetting] = useState<Forgetting>(null);
  const [pending, setPending] = useState<Pending>(null);
  const [review, setReview] = useState<BrainSourceKind | null>(null);
  const reviewing = sources?.find(source => source.kind === review && source.status === "consent_required");
  const activeForget = forgetting?.client === client ? forgetting : null;
  const forgetOpen = Boolean(activeForget);
  const cancelForget = useRef<HTMLButtonElement>(null);
  const closeReview = () => { if (!busy) setReview(null); };
  useEffect(() => { if (forgetOpen) cancelForget.current?.focus(); }, [forgetOpen]);

  const [hidden, setHidden] = useState(false);
  const refresh = useCallback(async () => {
    try {
      setSources((await client.list()).sources);
      setError(null);
    } catch (caught: unknown) {
      // Personal sources off (flag) or not offered on this computer: no rows, not an error.
      if (caught instanceof SourcesRequestError && (caught.status === 503 || caught.status === 404)) { setHidden(true); return; }
      setError((caught as { code?: unknown } | null)?.code ?? "unavailable");
    }
  }, [client]);
  useEffect(() => { void refresh(); }, [refresh]);

  // Undo is offered until the server's window closes; then the list shows the forgetting state.
  useEffect(() => {
    if (!pending) return undefined;
    const timer = setTimeout(() => { setPending(null); void refresh(); }, Math.max(0, pending.undoUntil - Date.now()));
    return () => clearTimeout(timer);
  }, [pending, refresh]);

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await refresh();
    } catch (caught: unknown) {
      setError((caught as { code?: unknown } | null)?.code ?? "unavailable");
    } finally {
      setBusy(false);
    }
  };

  const toggleScope = (source: BrainSource, key: (typeof GMAIL_SCOPES)[number]["key"]) => {
    if (!source.id || source.revision === null || source.scopes?.kind !== "gmail") return;
    const scopes: BrainSourceScopes = { ...source.scopes, [key]: !source.scopes[key] };
    void run(() => client.updateConsent(source.id!, source.revision!, scopes));
  };

  const openForget = async (source: BrainSource) => {
    const request = { client, source, preview: null, error: null };
    setForgetting(request);
    try {
      const preview = await client.forgetPreview(source.id ?? source.kind);
      setForgetting(current => current === request ? { ...request, preview } : current);
    } catch (caught: unknown) {
      const error = brainErrorCopy((caught as { code?: unknown } | null)?.code);
      setForgetting(current => current === request ? { ...request, error } : current);
    }
  };

  const confirmForget = () => {
    if (busy || !activeForget?.preview) return;
    const { source, preview } = activeForget;
    setForgetting(null);
    void run(async () => {
      const result = await client.forget(source.id ?? source.kind, preview.revision);
      setPending({ source, revision: result.revision, undoUntil: Date.parse(result.undoUntil) });
    });
  };

  const undo = () => {
    if (!pending || busy) return;
    const { source, revision } = pending;
    void run(async () => {
      await client.undoForget(source.id ?? source.kind, revision);
      setPending(current => current === pending ? null : current);
    });
  };

  const checkStatus = () => {
    setBusy(true);
    void refresh().finally(() => setBusy(false));
  };

  if (hidden) return null;
  return (
    <div className="mxb-sources">
      {error !== null && !reviewing && <p className="mxb-privacy__error" role="alert">{brainErrorCopy(error)}</p>}
      {sources === null && error === null && <div aria-busy="true" />}
      {sources && (
        <ul className="mxb-settings__sources">
          {sources.map((source) => {
            const name = NAMES[source.kind];
            const Icon = source.kind === "gmail" ? Mail : Calendar;
            const connected = source.status !== "not_connected";
            const cleanupPending = source.status === "forgetting" || source.status === "forget_pending";
            return (
              <li key={source.kind} className="mxb-settings__source" aria-label={name}>
                <Icon size={16} aria-hidden="true" />
                <span className="mxb-settings__source-main">
                  <span className="mxb-settings__source-name">{name}</span>
                  <span className="mxb-settings__source-meta">{meta(source)}</span>
                  {!cleanupPending && source.status !== "consent_required" && source.scopes?.kind === "gmail" && (
                    <span className="mxb-sources__scopes">
                      {GMAIL_SCOPES.map((scope) => (
                        <label key={scope.key} className="mxb-sources__scope">
                          <input
                            type="checkbox"
                            role="switch"
                            aria-label={scope.label}
                            checked={source.scopes?.kind === "gmail" ? source.scopes[scope.key] : false}
                            disabled={busy}
                            onChange={() => toggleScope(source, scope.key)}
                          />
                          <span>{scope.label}</span>
                        </label>
                      ))}
                    </span>
                  )}
                </span>
                {!connected && <button type="button" className="mxb-button" disabled={busy} aria-label={`Connect ${name}`} onClick={() => void run(() => client.connect(source.kind))}>Connect</button>}
                {source.status === "consent_required" && (
                  <button type="button" className="mxb-button" disabled={busy} onClick={() => {
                    setError(null);
                    setReview(source.kind);
                  }}>Review access</button>
                )}
                {connected && !cleanupPending && <button type="button" className="mxb-button mxb-button--ghost" disabled={busy} aria-label={`Forget ${name}`} onClick={() => void openForget(source)}>Forget</button>}
                {cleanupPending && <button type="button" className="mxb-button mxb-button--ghost" disabled={busy} aria-label={`Check ${name} status`} onClick={checkStatus}>Check status</button>}
              </li>
            );
          })}
        </ul>
      )}
      <Dialog tone="studio" open={Boolean(reviewing)} onClose={closeReview} className="mxb-sources__review ph-no-capture"
        aria-label={reviewing ? NAMES[reviewing.kind] + " access" : undefined}>
        {reviewing && (
          <>
            {error !== null && <p className="mxb-privacy__error" role="alert">{brainErrorCopy(error)}</p>}
            <SourceConsent key={reviewing.id + "/" + reviewing.revision} source={reviewing} busy={busy} onCancel={closeReview}
              onAllow={scopes => void run(async () => {
                if (!reviewing.id || reviewing.revision === null) return;
                const updated = await client.updateConsent(reviewing.id, reviewing.revision, scopes);
                if (updated.status === "consent_required" || !updated.scopes) throw new SourcesRequestError(503, "unavailable");
                setReview(null);
              })} />
          </>
        )}
      </Dialog>
      {pending && (
        <p className="mxb-sources__undo" role="status">
          Forgetting {NAMES[pending.source.kind]} in a few seconds.{" "}
          <button type="button" className="mxb-button mxb-button--ghost" disabled={busy} onClick={undo}>Undo</button>
        </p>
      )}
      <Dialog tone="studio" open={forgetOpen} onClose={() => setForgetting(null)} className="mxb-sources__forget ph-no-capture"
        aria-label={activeForget ? `Forget what Brain learned from ${NAMES[activeForget.source.kind]}?` : undefined}>
        {activeForget && <>
          <h2 className="mxb-sources__forget-title">Forget {NAMES[activeForget.source.kind]}?</h2>
          {!activeForget.preview && !activeForget.error && <p className="mxb-settings__source-meta" aria-busy="true">Checking what Brain learned…</p>}
          {activeForget.error && (
            <p className="mxb-privacy__error" role="alert">{activeForget.error}{" "}<button type="button" className="mxb-link" onClick={() => void openForget(activeForget.source)}>Retry preview</button></p>
          )}
          {activeForget.preview && (
            <>
              <p>{activeForget.preview.nothingLearned ? `Nothing learned from ${NAMES[activeForget.source.kind]} yet.` : forgetSummary(activeForget.preview)}</p>
              <div className="mxb-sources__forget-details">
                <p>{HOME[activeForget.source.kind]} Notes you wrote yourself stay.</p>
                {activeForget.preview.counts.accessGrant === 1 && <p>Matrix's access to {NAMES[activeForget.source.kind]} is removed.</p>}
              </div>
            </>
          )}
          <div className="mxb-sources__actions">
            <button type="button" className="mxb-button mxb-button--danger" disabled={busy || !activeForget.preview} onClick={confirmForget}>Forget</button>
            {onPause && <button type="button" className="mxb-button" onClick={() => { setForgetting(null); onPause(); }}>Pause instead</button>}
            <button ref={cancelForget} type="button" className="mxb-button mxb-button--ghost" onClick={() => setForgetting(null)}>Cancel</button>
          </div>
        </>}
      </Dialog>
    </div>
  );
}
