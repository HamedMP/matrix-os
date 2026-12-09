import { useState } from "react";
import { DEFAULT_RABBIT_SLIDERS, compileRabbitInstructions, sliderBandPhrase, type RabbitProfile } from "@matrix-os/contracts/rabbits";
import { NeedsMeters } from "./NeedsMeters.js";
import type { RabbitProfileFields } from "./profile-edit.js";
import { characterPreview } from "./rabbit-format.js";
import { AUTONOMY_LEVEL_LABEL } from "./AutonomyControl.js";
import { formatWorkHours } from "./work-schedule-fields.js";

/** R.12 Simple mode: how it behaves (two sliders) and what it needs; Advanced shows the real compiled configuration. */
export function SimpleProfileView({ profile, edit }: { profile: RabbitProfile; edit: (fields: RabbitProfileFields) => void }) {
  const [advanced, setAdvanced] = useState(false);
  const sliders = profile.sliders ?? DEFAULT_RABBIT_SLIDERS;
  const simple = [
    { key: "careful_bold" as const, left: "Careful", right: "Bold" },
    { key: "asks_does" as const, left: "Asks first", right: "Just does it" },
  ];
  return (
    <div className="matrix-rabbit-simple">
      <section className="matrix-rabbit-section" aria-labelledby="rabbit-behaves">
        <h2 id="rabbit-behaves">How it behaves</h2>
        {profile.isMatrixRabbit ? <p className="matrix-rabbit-caption">The rabbit is your built-in assistant; how it behaves is built in.</p> : simple.map((slider) => (
          <label key={slider.key} className="matrix-rabbit-slider">
            <span>{slider.left}</span>
            <input type="range" min={0} max={100} value={sliders[slider.key]} aria-label={`${slider.left} to ${slider.right}`}
              aria-valuetext={sliderBandPhrase(slider.key, sliders[slider.key])}
              onChange={(event) => edit({ sliders: { ...sliders, [slider.key]: Number(event.target.value) } })} />
            <span>{slider.right}</span>
          </label>
        ))}
      </section>
      <section className="matrix-rabbit-section" aria-labelledby="rabbit-needs-simple">
        <h2 id="rabbit-needs-simple">What it needs</h2>
        <NeedsMeters needs={profile.needs} />
      </section>
      <details className="matrix-hatch-advanced" open={advanced} onToggle={(event) => setAdvanced((event.target as HTMLDetailsElement).open)}>
        <summary>Advanced <span>model, prompt, tools, runs on, schedule, policy</span></summary>
        {advanced ? (
          <dl className="matrix-rabbit-advanced">
            <div><dt>Model</dt><dd>Matrix AI (managed) · falls back to your own key when credit runs out</dd></div>
            <div><dt>Runs on</dt><dd>{profile.home.label}</dd></div>
            <div><dt>Schedule</dt><dd>{formatWorkHours(profile.workHours)}</dd></div>
            <div><dt>Policy</dt><dd>{AUTONOMY_LEVEL_LABEL[profile.autonomy]}{Object.keys(profile.actionOverrides).length ? ` · ${Object.keys(profile.actionOverrides).length} overrides` : ""}</dd></div>
            <div><dt>Instructions</dt><dd><pre aria-label="Compiled instructions">{characterPreview(compileRabbitInstructions({
              name: profile.name, career: profile.career, purpose: profile.purpose ?? "", aspirations: profile.aspirations,
              traitChips: profile.traitChips, sliders,
            }))}</pre></dd></div>
          </dl>
        ) : null}
      </details>
    </div>
  );
}
