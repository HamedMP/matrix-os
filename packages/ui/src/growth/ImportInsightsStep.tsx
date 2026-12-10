"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Check } from "lucide-react";
import { Button } from "../Button.js";
import { Switch } from "../studio/primitives/Switch.js";
import "./import-insights.css";

const artwork = {
  quill: new URL("./import-insights-quill.webp", import.meta.url).href,
  medic: new URL("./import-insights-medic.webp", import.meta.url).href,
  planner: new URL("./import-insights-trip.webp", import.meta.url).href,
  habit: new URL("./import-insights-habit.webp", import.meta.url).href,
};

export interface ImportInsightsReview {
  chatCount: number;
  facts: readonly { id: string; text: string; basis: string }[];
  suggestions: readonly { id: string; title: string; detail: string; artwork: keyof typeof artwork }[];
}

interface ImportInsightsSelection {
  factIds: string[];
  suggestionIds: string[];
}

export interface ImportInsightsClient {
  load(jobId: string): Promise<ImportInsightsReview>;
  accept(jobId: string, selection: ImportInsightsSelection): Promise<void>;
}

interface ImportInsightsStepProps {
  jobId: string;
  client: ImportInsightsClient;
  onContinue: () => void;
}

type ReviewState = { kind: "loading" } | { kind: "error" } | { kind: "ready"; review: ImportInsightsReview };

export function ImportInsightsStep(props: ImportInsightsStepProps) {
  return (
    <div className="ph-no-capture">
      <ImportJobReview key={props.jobId} {...props} />
    </div>
  );
}

function ImportJobReview({ jobId, client, onContinue }: ImportInsightsStepProps) {
  const [state, setState] = useState<ReviewState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void client.load(jobId).then(
      review => { if (active) setState({ kind: "ready", review }); },
      () => { if (active) setState({ kind: "error" }); },
    );
    return () => { active = false; };
  }, [client, jobId, attempt]);

  if (state.kind === "loading") {
    return <div className="growth-insights-message" role="status">Loading your chat review…</div>;
  }
  if (state.kind === "error") {
    return (
      <div className="growth-insights-message">
        <p role="alert">Your chats are imported. We couldn’t load the review.</p>
        <div className="growth-insights-actions">
          <Button tone="studio" variant="ghost" size="sm" onClick={onContinue}>Not now</Button>
          <Button tone="studio" size="sm" onClick={() => {
            setState({ kind: "loading" });
            setAttempt(attempt + 1);
          }}>Retry</Button>
        </div>
      </div>
    );
  }
  if (state.review.facts.length === 0 && state.review.suggestions.length === 0) {
    return (
      <div className="growth-insights-message">
        <p>Nothing to suggest yet.</p>
        <Button tone="studio" size="sm" onClick={onContinue}>Continue</Button>
      </div>
    );
  }
  return <ReviewChoices review={state.review} jobId={jobId} client={client} onContinue={onContinue} />;
}

function ReviewChoices({ review, client, jobId, onContinue }: ImportInsightsStepProps & { review: ImportInsightsReview }) {
  const titleId = useId();
  const suggestionsId = useId();
  const [facts, setFacts] = useState(review.facts);
  const [selected, setSelected] = useState(() => review.suggestions.map(suggestion => suggestion.id));
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  async function accept() {
    setSaving(true);
    setFailed(false);
    try {
      await client.accept(jobId, { factIds: facts.map(fact => fact.id), suggestionIds: selected });
    } catch (error) {
      console.warn("[growth] import choices could not be saved", error instanceof Error ? error.name : "unknown");
      if (active.current) {
        setFailed(true);
        setSaving(false);
      }
      return;
    }
    if (active.current) onContinue();
  }

  return (
    <div className="growth-insights-grid">
      <section className="growth-insights-panel growth-insights-learned" aria-labelledby={titleId}>
        <h2 id={titleId}>Here’s what I learned from {review.chatCount.toLocaleString("en-US")} chats</h2>
        <ul className="growth-insights-facts">
          {facts.map(fact => (
            <li key={fact.id}>
              <Check size={14} aria-hidden="true" />
              <div>{fact.text}<small>{fact.basis}</small></div>
              <Button tone="studio" variant="ghost" size="sm" aria-label={`Forget ${fact.text}`} disabled={saving}
                onClick={() => setFacts(current => current.filter(candidate => candidate.id !== fact.id))}>Forget</Button>
            </li>
          ))}
        </ul>
        <p className="growth-insights-note">Nothing is saved until you press Add.</p>
      </section>
      <section className="growth-insights-panel" aria-labelledby={suggestionsId}>
        <h2 id={suggestionsId}>Suggested for you</h2>
        <ul className="growth-insights-suggestions">
          {review.suggestions.map(suggestion => (
            <li key={suggestion.id}>
              <img src={artwork[suggestion.artwork]} alt=""
                data-rabbit={suggestion.artwork === "quill" || suggestion.artwork === "medic" ? "" : undefined} />
              <div>{suggestion.title}<small>{suggestion.detail}</small></div>
              <Switch label={suggestion.title} checked={selected.includes(suggestion.id)} disabled={saving}
                onCheckedChange={checked => setSelected(ids => checked
                  ? [...ids, suggestion.id] : ids.filter(id => id !== suggestion.id))} />
            </li>
          ))}
        </ul>
        {failed && <p className="growth-insights-error" role="alert">Couldn’t save your choices. Try Add again.</p>}
        <div className="growth-insights-actions">
          <Button tone="studio" variant="ghost" size="sm" disabled={saving} onClick={onContinue}>Not now</Button>
          <Button tone="studio" size="sm" disabled={saving || (selected.length === 0 && facts.length === 0)}
            onClick={() => { void accept(); }}>
            {saving ? "Saving…" : selected.length ? `Add ${selected.length} and continue` : "Add and continue"}
          </Button>
        </div>
      </section>
    </div>
  );
}
