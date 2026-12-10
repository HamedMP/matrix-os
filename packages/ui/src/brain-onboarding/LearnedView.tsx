import type { BrainNotedChip, BrainNotedKind, BrainOnboardingState } from "@matrix-os/contracts/brain";
import { CalendarDays, Clock, Folder, Heart, MapPin, PawPrint, Users } from "lucide-react";
import { NotedChips } from "./NotedChips.js";
import { LearnedSources, useLearnedEntities } from "./LearnedSources.js";
import type { OnboardingClient } from "./onboarding-client.js";

const GROUPS: ReadonlyArray<{ kind: BrainNotedKind; title: string; Icon: typeof Users }> = [
  { kind: "person", title: "People", Icon: Users },
  { kind: "routine", title: "Recurring", Icon: Clock },
  { kind: "place", title: "Places", Icon: MapPin },
  { kind: "work", title: "Work and projects", Icon: Folder },
  { kind: "interest", title: "Interests", Icon: Heart },
  { kind: "pet", title: "Pets", Icon: PawPrint },
  { kind: "date", title: "Dates", Icon: CalendarDays },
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
  const reviewing = busy || sources.loading || sources.dismissing;
  return (
    <div className="her-stage her-stage--learned">
      <h1 className="her-title">Here's what I learned</h1>
      <p className="her-subtitle">Fix anything I got wrong. Nothing is saved until you say it looks right.</p>
      {sources.loading && <p className="her-subtitle" role="status">Checking what I learned…</p>}
      {sources.error === "load" && (
        <p className="her-subtitle" role="status">
          Couldn't load the items from your connected sources.{" "}
          <button type="button" className="her-button" disabled={reviewing} onClick={sources.retry}>Retry</button>
        </p>
      )}
      {nothing && !sources.loading && !sources.error ? (
        <p className="her-subtitle">I didn't note anything yet. Go back and tell me a little more.</p>
      ) : (
        <div className="her-review-grid">
          {groups.map((group) => (
            <section key={group.kind} className="her-card her-review-card" aria-label={group.title}>
              <header><span className="her-review-icon"><group.Icon size={15} aria-hidden="true" /></span><h2>{group.title}</h2><span className="her-review-count">{group.chips.length}</span></header>
              <NotedChips noted={group.chips} disabled={reviewing} review onChange={(chips) => replaceGroup(group.kind, chips)} />
            </section>
          ))}
          <LearnedSources entities={sources.entities} dismissFailed={sources.error === "dismiss"} busy={reviewing} onDismiss={(entity) => { void sources.dismiss(entity); }} />
        </div>
      )}
      <div className="her-footer">
        <button type="button" className="her-button her-button--ghost" disabled={busy || sources.dismissing} onClick={onBack}>Back</button>
        <button type="button" className="her-button her-button--primary" disabled={reviewing || nothing} onClick={() => onConfirm(sources.entities.map(({ id, revision }) => ({ id, revision })))}>Looks right</button>
      </div>
    </div>
  );
}
