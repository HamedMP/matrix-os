import { useCallback, useEffect, useState } from "react";
import { CalendarHeart, CalendarRange, CreditCard, House, Users } from "lucide-react";
import { brainErrorCopy, type BrainSuggestion, type BrainSuggestionsResponse } from "@matrix-os/contracts/brain";
import { OnboardingRequestError, type OnboardingClient } from "./onboarding-client.js";

const ICONS: Readonly<Record<BrainSuggestion["app"], typeof Users>> = {
  "brain-people": Users, "brain-subscriptions": CreditCard, events: CalendarRange, birthdays: CalendarHeart, chores: House,
};

/**
 * C6: apps that fit what was Noted. Accept / Not now apply at once and reconcile with the server's
 * revision; Undo is offered while the decision's window is open. The counter shows persisted decisions.
 * Routines and rabbits join when WS-6 provides them (their columns are hidden until then).
 */
export function SuggestionsView({ client, onContinue, onBack }: { client: OnboardingClient; onContinue(): void; onBack(): void }) {
  const [data, setData] = useState<BrainSuggestionsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const reload = useCallback(() => client.suggestions().then(setData), [client]);
  useEffect(() => {
    reload().catch((caught: unknown) => setError(brainErrorCopy(caught instanceof OnboardingRequestError ? caught.code : undefined)));
  }, [reload]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);

  const decide = async (suggestion: BrainSuggestion, decision: "accept" | "not_now" | "undo") => {
    setPending(suggestion.id);
    setError(null);
    try {
      await client.decide(suggestion.id, decision, suggestion.revision);
    } catch (caught: unknown) {
      setError(caught instanceof OnboardingRequestError && caught.status === 409 ? "That changed in another window." : brainErrorCopy(caught instanceof OnboardingRequestError ? caught.code : undefined));
    } finally {
      await reload().catch((caught: unknown) => setError(brainErrorCopy(caught instanceof OnboardingRequestError ? caught.code : undefined)));
      setPending(null);
    }
  };

  return (
    <div className="her-stage her-stage--wide">
      <h1 className="her-title">Here's what I can set up for you</h1>
      <p className="her-subtitle">Accept what helps. Everything can be changed later.</p>
      {error ? <p className="her-error" role="alert">{error}</p> : null}
      {!data ? <p className="her-subtitle" aria-busy="true">Loading suggestions…</p> : (
        <div className="her-columns">
          <section aria-label="Apps">
            <div className="her-column__label">Apps</div>
            {data.suggestions.map((suggestion) => {
              const Icon = ICONS[suggestion.app];
              const decided = suggestion.status !== "pending";
              const canUndo = decided && suggestion.undoUntil !== null && Date.parse(suggestion.undoUntil) > now;
              return (
                <article key={suggestion.id} className={`her-suggestion${suggestion.status === "accepted" ? " her-suggestion--accepted" : ""}${suggestion.status === "declined" ? " her-suggestion--declined" : ""}`}>
                  <header className="her-suggestion__head"><Icon size={16} aria-hidden="true" /><span>{suggestion.title}</span></header>
                  <p className="her-suggestion__why">{suggestion.why}</p>
                  <div className="her-suggestion__actions">
                    {suggestion.status === "pending" ? (
                      <>
                        <button type="button" className="her-button her-button--primary" disabled={pending === suggestion.id} onClick={() => decide(suggestion, "accept")}>Accept</button>
                        <button type="button" className="her-button her-button--ghost" disabled={pending === suggestion.id} onClick={() => decide(suggestion, "not_now")}>Not now</button>
                      </>
                    ) : (
                      <>
                        <span className={`her-badge${suggestion.status === "accepted" ? " her-badge--ok" : ""}`}>{suggestion.status === "accepted" ? "Added" : "Not now"}</span>
                        {canUndo ? <button type="button" className="her-button her-button--ghost" disabled={pending === suggestion.id} onClick={() => decide(suggestion, "undo")}>Undo</button> : null}
                      </>
                    )}
                  </div>
                </article>
              );
            })}
          </section>
        </div>
      )}
      <div className="her-footer">
        <button type="button" className="her-button her-button--ghost" onClick={onBack}>Back</button>
        {data ? <span className="her-counter" aria-live="polite">{data.counts.accepted} added · {data.counts.declined} not now</span> : null}
        <button type="button" className="her-button her-button--primary" disabled={!data} onClick={onContinue}>Continue</button>
      </div>
    </div>
  );
}
