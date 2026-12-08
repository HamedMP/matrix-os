import type { BrainNotedChip, BrainNotedKind, BrainOnboardingState } from "@matrix-os/contracts/brain";
import { NotedChips } from "./NotedChips.js";
import { LearnedSources, useLearnedEntities } from "./LearnedSources.js";
import type { OnboardingClient } from "./onboarding-client.js";

const GROUPS: ReadonlyArray<{ kind: BrainNotedKind; title: string }> = [
  { kind: "person", title: "People" },
  { kind: "routine", title: "Recurring" },
  { kind: "place", title: "Places" },
  { kind: "work", title: "Work and projects" },
  { kind: "interest", title: "Interests" },
  { kind: "pet", title: "Pets" },
  { kind: "date", title: "Dates" },
];

/**
 * C5 "Here's what I learned": what was Noted, grouped, each chip still correctable. Nothing is saved
 * until "Looks right" (O-4); then the person notes are written and suggestions follow.
 */
export function LearnedView({ client, session, busy, onNoted, onConfirm, onBack }: {
  client: OnboardingClient;
  session: BrainOnboardingState;
  busy: boolean;
  onNoted(next: BrainNotedChip[]): void;
  /** Receives the candidates on screen, so only what the owner reviewed is confirmed. */
  onConfirm(reviewed: ReadonlyArray<{ id: string; revision: number }>): void;
  onBack(): void;
}) {
  const groups = GROUPS.map((group) => ({ ...group, chips: session.noted.filter((chip) => chip.kind === group.kind) })).filter((group) => group.chips.length > 0);
  const replaceGroup = (kind: BrainNotedKind, chips: BrainNotedChip[]) =>
    onNoted([...session.noted.filter((chip) => chip.kind !== kind), ...chips]);
  const sources = useLearnedEntities(client);
  const nothing = groups.length === 0 && sources.entities.length === 0;
  return (
    <div className="her-stage her-stage--wide">
      <h1 className="her-title">Here's what I learned</h1>
      <p className="her-subtitle">Fix anything I got wrong. Nothing is saved until you say it looks right.</p>
      {nothing ? (
        <p className="her-subtitle">I didn't note anything yet. Go back and tell me a little more.</p>
      ) : (
        <div className="her-columns">
          {groups.map((group) => (
            <section key={group.kind} className="her-suggestion" aria-label={group.title}>
              <div className="her-column__label">{group.title} · {group.chips.length}</div>
              <NotedChips noted={group.chips} disabled={busy} onChange={(chips) => replaceGroup(group.kind, chips)} />
            </section>
          ))}
          <LearnedSources entities={sources.entities} error={sources.error} busy={busy} onDismiss={(entity) => { void sources.dismiss(entity); }} />
        </div>
      )}
      <div className="her-footer">
        <button type="button" className="her-button her-button--ghost" disabled={busy} onClick={onBack}>Back</button>
        <button type="button" className="her-button her-button--primary" disabled={busy || nothing} onClick={() => onConfirm(sources.entities.map(({ id, revision }) => ({ id, revision })))}>Looks right</button>
      </div>
    </div>
  );
}
