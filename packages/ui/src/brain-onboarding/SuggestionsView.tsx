import { useCallback, useEffect, useState } from "react";
import { CalendarHeart, CalendarRange, CreditCard, House, Users } from "lucide-react";
import { brainErrorCopy, type BrainSuggestion, type BrainSuggestionsResponse } from "@matrix-os/contracts/brain";
import { OnboardingRequestError, type OnboardingClient } from "./onboarding-client.js";

const ICONS: Readonly<Record<BrainSuggestion["app"], typeof Users>> = {
  "brain-people": Users, "brain-subscriptions": CreditCard, events: CalendarRange, birthdays: CalendarHeart, chores: House,
};

const errorCopy = (caught: unknown) => brainErrorCopy(caught instanceof OnboardingRequestError ? caught.code : undefined);

/**
 * C6: apps that fit what was Noted. Accept / Not now apply at once and reconcile with the server's
 * revision; Undo is offered while the decision's window is open. The counter shows persisted decisions.
 * Routines and rabbits join when WS-6 provides them (their columns are hidden until then).
 */
export function SuggestionsView({ client, onContinue, onBack }: { client: OnboardingClient; onContinue(): Promise<void>; onBack(): void }) {
  const [data, setData] = useState<BrainSuggestionsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const reload = useCallback(() => client.suggestions().then(setData), [client]);
  const load = useCallback(() => {
    setError(null);
    return reload().catch((caught: unknown) => setError(errorCopy(caught)));
  }, [reload]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);

  const decide = async (suggestion: BrainSuggestion, decision: "accept" | "not_now" | "undo") => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await client.decide(suggestion.id, decision, suggestion.revision);
    } catch (caught: unknown) {
      setError(caught instanceof OnboardingRequestError && caught.status === 409 ? "That changed in another window." : errorCopy(caught));
    } finally {
      await reload().catch((caught: unknown) => setError(errorCopy(caught)));
      setBusy(false);
    }
  };

  const finish = async () => {
    if (busy || !data) return;
    setBusy(true);
    setError(null);
    try { await onContinue(); }
    catch (caught: unknown) { setError(errorCopy(caught)); }
    finally { setBusy(false); }
  };

  return (
    <div className="her-stage her-stage--suggestions">
      <h1 className="her-title">Here's what I can set up for you</h1>
      <p className="her-subtitle">Accept what helps. Everything can be changed later.</p>
      {error ? <p className="her-error" role="alert">{error}</p> : null}
      {!data && !error && <p className="her-subtitle" aria-busy="true">Loading suggestions…</p>}
      {!data && error && <button type="button" className="her-button" onClick={() => void load()}>Retry</button>}
      {data && (
        <section className="her-suggestion-group" aria-label="Apps">
          <div className="her-column__label">Apps</div>
          <div className="her-suggestion-grid">
            {data.suggestions.map((suggestion) => {
              const Icon = ICONS[suggestion.app];
              const decided = suggestion.status !== "pending";
              const canUndo = decided && suggestion.undoUntil !== null && Date.parse(suggestion.undoUntil) > now;
              return (
                <article key={suggestion.id} className={`her-suggestion${suggestion.status === "accepted" ? " her-suggestion--accepted" : ""}${suggestion.status === "declined" ? " her-suggestion--declined" : ""}`}>
                  <header className="her-suggestion__head"><span className="her-review-icon"><Icon size={16} aria-hidden="true" /></span><span>{suggestion.title}</span></header>
                  <p className="her-suggestion__why">{suggestion.why}</p>
                  <div className="her-suggestion__actions">
                    {suggestion.status === "pending" ? (
                      <>
                        <button type="button" className="her-button her-button--primary" disabled={busy} onClick={() => void decide(suggestion, "accept")}>Accept</button>
                        <button type="button" className="her-button her-button--ghost" disabled={busy} onClick={() => void decide(suggestion, "not_now")}>Not now</button>
                      </>
                    ) : (
                      <>
                        <span className={`her-badge${suggestion.status === "accepted" ? " her-badge--ok" : ""}`}>{suggestion.status === "accepted" ? "Added" : "Not now"}</span>
                        {canUndo ? <button type="button" className="her-button her-button--ghost" disabled={busy} onClick={() => void decide(suggestion, "undo")}>Undo</button> : null}
                      </>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}
      <div className="her-footer">
        <button type="button" className="her-button her-button--ghost" onClick={onBack} disabled={busy}>Back</button>
        {data ? <span className="her-counter" aria-live="polite">{data.counts.accepted} added · {data.counts.declined} not now</span> : null}
        <button type="button" className="her-button her-button--primary" disabled={!data || busy} onClick={() => void finish()}>Continue</button>
      </div>
    </div>
  );
}
