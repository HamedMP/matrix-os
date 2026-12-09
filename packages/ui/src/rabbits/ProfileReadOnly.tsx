import { useContext, useId } from "react";
import { RABBIT_SLIDERS, sliderBandPhrase, type RabbitMemoryItem, type RabbitProfile, type RabbitSliderKey } from "@matrix-os/contracts/rabbits";
import { AUTONOMY_LEVEL_LABEL } from "./AutonomyControl.js";
import type { RabbitsClient } from "./rabbits-client.js";
import { Button } from "../Button.js";
import { RabbitStudioPresentation } from "./studio-rabbit-navigation.js";
import { formatReportsTo, formatWorkHours, useReportsToRabbits } from "./work-schedule-fields.js";

/** Live Figma R.2 reads as a profile, not a form: these are the read-only views the Edit toggle swaps for the editors. */

export function ReadOnlyTraits({ profile }: { profile: RabbitProfile }) {
  return (
    <section className="matrix-rabbit-section" aria-labelledby="rabbit-traits">
      <h2 id="rabbit-traits">Traits</h2>
      {profile.traitChips.length > 0 ? <ul className="matrix-rabbit-chips">{profile.traitChips.map((chip) => <li key={chip}>{chip}</li>)}</ul> : null}
      <ul className="matrix-rabbit-trait-bars">
        {RABBIT_SLIDERS.map((slider) => {
          const value = profile.sliders[slider.key as RabbitSliderKey];
          return (
            <li key={slider.key} className="matrix-rabbit-slider">
              <span>{slider.left}</span>
              <span className="matrix-rabbit-needs-track" aria-hidden="true"><span className="matrix-rabbit-needs-fill" style={{ width: `${value}%` }} /></span>
              <span>{slider.right}</span>
              <span className="matrix-rabbit-sr-only">{sliderBandPhrase(slider.key, value)}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The level in words; `onOpen` offers the R.11 page with the level cards and per-action overrides. */
export function ReadOnlyAutonomy({ autonomy, onOpen }: { autonomy: RabbitProfile["autonomy"]; onOpen?: () => void }) {
  const studio = useContext(RabbitStudioPresentation);
  return (
    <section className="matrix-rabbit-section" aria-labelledby="rabbit-autonomy">
      <h2 id="rabbit-autonomy">Autonomy</h2>
      <p className="matrix-rabbit-fact-line">{AUTONOMY_LEVEL_LABEL[autonomy]}</p>
      {onOpen ? <Button variant="ghost" size="sm" tone={studio ? "studio" : undefined} className="matrix-rabbit-section-link" onClick={onOpen}>Autonomy and overrides</Button> : null}
    </section>
  );
}

function ReportsToName({ profile, client }: { profile: RabbitProfile; client: RabbitsClient }) {
  const rabbits = useReportsToRabbits(client, profile.rabbitId);
  return <>{formatReportsTo(profile.reportsTo, rabbits)}</>;
}

/** Role, hours and manager as lines; nothing set means no section. Work identities already show as Inventory tiles. */
export function ReadOnlyWork({ profile, client }: { profile: RabbitProfile; client: RabbitsClient }) {
  const id = useId();
  if (!profile.role && !profile.workHours && !profile.reportsTo) return null;
  return (
    <section className="matrix-rabbit-section" aria-labelledby={id}>
      <h2 id={id}>Work</h2>
      <dl className="matrix-rabbit-facts">
        {profile.role ? <><dt>Role</dt><dd>{profile.role}</dd></> : null}
        <dt>Works</dt><dd>{formatWorkHours(profile.workHours)}</dd>
        {profile.reportsTo ? <><dt>Reports to</dt><dd>{profile.reportsTo.kind === "rabbit" ? <ReportsToName profile={profile} client={client} /> : profile.reportsTo.ref}</dd></> : null}
      </dl>
    </section>
  );
}

export function memoryMeta(item: RabbitMemoryItem): string {
  const source = item.source === "chat" ? "From chat" : item.source === "web" ? "From the web" : "Learned";
  return `${source} · ${new Date(item.updatedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
}

export function ReadOnlyMemoryRow({ item }: { item: RabbitMemoryItem }) {
  return (
    <li data-pinned={item.pinned || undefined}>
      <span className="matrix-rabbit-memory-text">{item.content}</span>
      <span className="matrix-rabbit-memory-meta">{item.pinned ? "Pinned · " : ""}{memoryMeta(item)}</span>
    </li>
  );
}
