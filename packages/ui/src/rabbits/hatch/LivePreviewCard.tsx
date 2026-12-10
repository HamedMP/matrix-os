import { DEFAULT_RABBIT_SLIDERS, RABBIT_SLIDERS, sliderBandPhrase, type HatchDraftPayload, type RabbitTemplateSummary } from "@matrix-os/contracts/rabbits";
import { RabbitAvatar } from "../RabbitAvatar.js";
import { DEFAULT_HATCH_LOOK } from "./careers.js";

const AUTONOMY = { ask_all: "Asks for everything", ask_risky: "Asks before risky steps", act_report: "Act and report", full: "Full autonomy" } as const;

/** R.3–R.5c persistent preview: renders from local draft state, so it updates in the same frame as the input. */
export function LivePreviewCard({ payload, stepLabel, template }: { payload: HatchDraftPayload; stepLabel: string; template?: RabbitTemplateSummary }) {
  const sliders = payload.sliders ?? DEFAULT_RABBIT_SLIDERS;
  const personality = RABBIT_SLIDERS.map((slider) => sliderBandPhrase(slider.key, sliders[slider.key])).filter((phrase) => phrase !== "Balanced");
  const name = payload.name?.trim() || "Your rabbit";
  const draftTitle = name === template?.name ? "Draft from" : `${name} · Draft from`;
  return (
    <aside className="matrix-hatch-preview" aria-label="Preview" data-template={Boolean(template) || undefined}>
      <header><strong>{template ? `${draftTitle} ${template.name}` : name}</strong><span className="matrix-rabbit-pill">{stepLabel}</span></header>
      <RabbitAvatar look={payload.look ?? DEFAULT_HATCH_LOOK} size={96} />
      {template ? (
        <dl className="matrix-hatch-template-details">
          <div><dt>Trigger</dt><dd>{template.trigger}</dd></div>
          <div><dt>Schedule</dt><dd>Off</dd></div>
        </dl>
      ) : null}
      <dl>
        <div><dt>Purpose</dt><dd>{payload.purpose?.trim() || "…"}</dd></div>
        <div><dt>Personality</dt><dd>{[...(payload.traitChips ?? []), ...personality].join(" · ") || "…"}</dd></div>
        <div><dt>Skills</dt><dd>{payload.skillAreas?.length ? payload.skillAreas.join(" · ") : "…"}</dd></div>
        <div><dt>Environment</dt><dd>{payload.autonomy ? AUTONOMY[payload.autonomy] : "…"}</dd></div>
      </dl>
    </aside>
  );
}
