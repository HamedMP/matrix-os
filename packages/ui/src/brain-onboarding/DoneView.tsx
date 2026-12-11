import { Check, ShieldCheck } from "lucide-react";
import { studioCommands, useRegistry } from "../studio/registry/index.js";

/** WS-6's "New rabbit" Studio command; Her offers it only while it is registered (C7 hand-off). */
const NEW_RABBIT_COMMAND = "rabbits.new";
import type { BrainOnboardingSummary } from "@matrix-os/contracts/brain";

/** C8: only what was actually created, from the database. Never an empty "Set up for you" list. */
export function DoneView({ summary, onClose, onAsk, onSeeSuggestions, onStartUsingMatrix = onClose }: {
  summary: BrainOnboardingSummary;
  /** False means the originating owner can no longer act on this card. */
  onClose(): boolean | void;
  onAsk(): void;
  onSeeSuggestions(): void;
  onStartUsingMatrix?(): void;
}) {
  const hasApps = summary.apps.length > 0;
  const hasBrainDetails = summary.notes > 0 || summary.people > 0 || summary.noted > 0;
  const nothing = !hasApps && !hasBrainDetails;
  const commands = useRegistry(studioCommands);
  const newRabbit = commands.find((command) => command.id === NEW_RABBIT_COMMAND);
  return (
    <div className="her-stage">
      <section className="her-done" aria-label="Brain setup finished">
        <header className="her-done__head">
          <span className="her-done__badge" aria-hidden="true"><Check size={26} /></span>
          <div>
            <h1 className="her-done__title">{nothing ? "Your Brain is ready." : "You're all set"}</h1>
            {nothing && <p className="her-subtitle">Nothing else was set up. You can add apps whenever you like.</p>}
          </div>
        </header>
        {!nothing && (
          <>
            <div className="her-column__label">Set up for you</div>
            <ul className="her-done__list">
              {hasBrainDetails && <li><Check size={14} aria-hidden="true" /> Brain: {summary.notes.toLocaleString()} {summary.notes === 1 ? "note" : "notes"}{summary.people > 0 ? `, ${summary.people} ${summary.people === 1 ? "person" : "people"}` : ""}, {summary.noted} {summary.noted === 1 ? "thing" : "things"} noted</li>}
              {hasApps && <li><Check size={14} aria-hidden="true" /> Apps: {summary.apps.map((app) => app.title).join(", ")}</li>}
            </ul>
          </>
        )}
        <p className="her-done__privacy"><ShieldCheck size={14} aria-hidden="true" /> Your notes stay on your computer. Change it in Settings → Brain.</p>
        <div className="her-done__actions">
          <button type="button" className="her-button her-button--primary" onClick={onStartUsingMatrix}>Start using Matrix</button>
          <button type="button" className="her-button" onClick={onAsk}>Ask your brain</button>
          {newRabbit ? <button type="button" className="her-button" onClick={() => { if (onClose() !== false) newRabbit.run(); }}>Hatch your first rabbit</button> : null}
          {!hasApps ? <button type="button" className="her-button her-button--ghost" onClick={onSeeSuggestions}>See suggestions again</button> : null}
        </div>
      </section>
    </div>
  );
}
