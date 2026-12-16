"use client";

/**
 * The empty first board (spec 2797 → Decisions; Apps worth suggesting first):
 * three quiet suggestions under the centred composer. "start from someone's"
 * opens the starter spaces and the suggested apps, one tap each.
 */
import { useState } from "react";
import { Suggestions } from "./Suggestions";
import { STARTER_SPACES, SUGGESTED_APPS, type StarterSpaceId, type SuggestedAppId } from "./types";

const ASKS = ["make me a home", "surprise me"] as const;
const START_FROM = "start from someone's";

export interface EmptyBoardProps {
  disabled?: boolean;
  onSuggestion(words: string): void;
  onStarter(id: StarterSpaceId): void;
  onSuggestedApp(id: SuggestedAppId): void;
}

export function EmptyBoard({ disabled = false, onSuggestion, onStarter, onSuggestedApp }: EmptyBoardProps) {
  const [startersOpen, setStartersOpen] = useState(false);
  return (
    <>
      <Suggestions
        label="Suggestions"
        disabled={disabled}
        items={[
          ...ASKS.map((words) => ({ label: words, onSelect: () => onSuggestion(words) })),
          { label: START_FROM, expanded: startersOpen, onSelect: () => setStartersOpen((open) => !open) },
        ]}
      />
      {startersOpen ? (
        <>
          <Suggestions
            label="Starter spaces"
            disabled={disabled}
            items={STARTER_SPACES.map((space) => ({ label: space.label, onSelect: () => onStarter(space.id) }))}
          />
          <Suggestions
            label="Suggested apps"
            disabled={disabled}
            items={SUGGESTED_APPS.map((app) => ({ label: app.label, onSelect: () => onSuggestedApp(app.id) }))}
          />
        </>
      ) : null}
    </>
  );
}
