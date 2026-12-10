import { useState, type FormEvent, type ReactNode } from "react";
import { Plus, Zap } from "lucide-react";
import {
  DEFAULT_RABBIT_SLIDERS, RABBIT_ACCESSORIES, RABBIT_BUDGET_STEP_MICRO_USD, RABBIT_DEFAULT_BUDGET_MICRO_USD, RABBIT_EARS, RABBIT_EYES,
  RABBIT_FUR_COLOURS, RABBIT_SLIDERS, RabbitAspirationSchema, RabbitTraitChipSchema, sliderBandPhrase,
  type HatchDraftPayload, type RabbitLook,
} from "@matrix-os/contracts/rabbits";
import { RabbitFlatAvatar } from "../RabbitFlatAvatar.js";
import { DEFAULT_HATCH_LOOK, RABBIT_CAREERS } from "./careers.js";
import { PhotoLookPanel } from "./PhotoLookPanel.js";
import { RabbitSelect } from "../RabbitSelect.js";
import { RabbitWorkSection } from "../RabbitWorkSection.js";
import type { RabbitWorkEditor } from "../use-rabbit-work-fields.js";
import { ReportsToField, WorkHoursField, type ReportsToRabbit } from "../work-schedule-fields.js";

export interface StepProps { payload: HatchDraftPayload; update: (fields: HatchDraftPayload) => void }
const label = (value: string) => value.replace(/_/g, " ").replace(/^./, (first) => first.toUpperCase());

function ChipList({ items, onRemove, onAdd, max, placeholder, validate, icon }: {
  items: readonly string[]; onRemove: (item: string) => void; onAdd: (item: string) => void; max: number; placeholder: string;
  validate: (value: string) => boolean;
  /** Drawn before each chip (R.3 aspirations carry a bolt). */
  icon?: ReactNode;
}) {
  const [draft, setDraft] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = draft.trim();
    if (!value || items.length >= max || !validate(value) || items.some((item) => item.toLowerCase() === value.toLowerCase())) return;
    onAdd(value);
    setDraft("");
  };
  return (
    <ul className="matrix-rabbit-chips">
      {items.map((item) => <li key={item}>{icon}<span>{item}</span><button type="button" aria-label={`Remove ${item}`} onClick={() => onRemove(item)}>×</button></li>)}
      {items.length < max ? <li className="matrix-rabbit-chip-add"><form onSubmit={submit}><Plus aria-hidden="true" size={13} />
        <input aria-label={placeholder} placeholder={placeholder} value={draft} onChange={(event) => setDraft(event.target.value)} /></form></li> : null}
    </ul>
  );
}

/** R.3 Purpose: free text, aspirations, career, template quick picks (B5). */
const CAREER_OPTIONS = RABBIT_CAREERS.map((entry) => ({ value: entry.career, label: entry.career }));

export function PurposeStep({ payload, update, children }: StepProps & { children?: ReactNode }) {
  const aspirations = payload.aspirations ?? [];
  return (
    <div className="matrix-hatch-step matrix-hatch-purpose">
      <label className="matrix-hatch-field">
        <span>What is your rabbit for?</span>
        <textarea rows={2} maxLength={1000} value={payload.purpose ?? ""} placeholder="Describe what your rabbit should do"
          onChange={(event) => update({ purpose: event.target.value })} />
      </label>
      <div className="matrix-hatch-field">
        <span>Aspirations</span>
        <ChipList items={aspirations} max={8} placeholder="Add an aspiration" icon={<Zap aria-hidden="true" size={13} />}
          validate={(value) => RabbitAspirationSchema.safeParse(value).success}
          onAdd={(value) => update({ aspirations: [...aspirations, value] })} onRemove={(value) => update({ aspirations: aspirations.filter((item) => item !== value) })} />
      </div>
      <div className="matrix-hatch-field">
        <span>Career</span>
        <div className="matrix-hatch-career">
          <RabbitSelect label="Career" placeholder="Choose a career" value={payload.career ?? ""} options={CAREER_OPTIONS} onChange={(career) => {
            const match = RABBIT_CAREERS.find((entry) => entry.career === career);
            update({ career, ...(match && !payload.look ? { look: match.look } : {}) });
          }} />
          {children}
        </div>
      </div>
      <label className="matrix-hatch-field matrix-hatch-name">
        <span>Name</span>
        <input maxLength={80} value={payload.name ?? ""} placeholder="Name your rabbit"
          onChange={(event) => update({ name: event.target.value.trim() ? event.target.value : null })} />
      </label>
    </div>
  );
}

function OptionRow<T extends string>({ name, options, value, onPick }: { name: string; options: readonly T[]; value: T; onPick: (value: T) => void }) {
  return (
    <div className="matrix-hatch-options" role="radiogroup" aria-label={name}>
      <span>{name}</span>
      {options.map((option) => <button key={option} type="button" role="radio" aria-checked={option === value} onClick={() => onPick(option)}>{label(option)}</button>)}
    </div>
  );
}

/** R.4 Personality: traits, four sliders, look (colour × eyes × ears × accessory). Voice waits for WS-14. */
export function PersonalityStep({ payload, update }: StepProps) {
  const sliders = payload.sliders ?? DEFAULT_RABBIT_SLIDERS;
  const look: RabbitLook = payload.look ?? DEFAULT_HATCH_LOOK;
  const chips = payload.traitChips ?? [];
  const setLook = (fields: Partial<RabbitLook>) => update({ look: { ...look, ...fields } });
  return (
    <div className="matrix-hatch-step">
      <h2>Personality</h2>
      {RABBIT_SLIDERS.map((slider) => (
        <label key={slider.key} className="matrix-rabbit-slider">
          <span>{slider.left}</span>
          <input type="range" min={0} max={100} value={sliders[slider.key]} aria-label={`${slider.left} to ${slider.right}`}
            aria-valuetext={sliderBandPhrase(slider.key, sliders[slider.key])}
            onChange={(event) => update({ sliders: { ...sliders, [slider.key]: Number(event.target.value) } })} />
          <span>{slider.right}</span>
        </label>
      ))}
      <div className="matrix-hatch-field">
        <span>Traits</span>
        <ChipList items={chips} max={5} placeholder="Add a trait" validate={(value) => RabbitTraitChipSchema.safeParse(value).success}
          onAdd={(value) => update({ traitChips: [...chips, value] })} onRemove={(value) => update({ traitChips: chips.filter((item) => item !== value) })} />
      </div>
      <h2>Look</h2>
      <div className="matrix-hatch-options" role="radiogroup" aria-label="Colour">
        <span>Colour</span>
        {RABBIT_FUR_COLOURS.map((colour) => (
          <button key={colour} type="button" role="radio" aria-checked={look.colour === colour} aria-label={label(colour)} onClick={() => setLook({ colour })}>
            <RabbitFlatAvatar look={{ ...look, colour }} size={24} />
          </button>
        ))}
      </div>
      <PhotoLookPanel onUse={(next) => update({ look: next })} />
      <OptionRow name="Ears" options={RABBIT_EARS} value={look.ears} onPick={(ears) => setLook({ ears })} />
      <OptionRow name="Eyes" options={RABBIT_EYES} value={look.eyes} onPick={(eyes) => setLook({ eyes })} />
      <OptionRow name="Accessory" options={RABBIT_ACCESSORIES} value={look.accessory} onPick={(accessory) => setLook({ accessory })} />
    </div>
  );
}

/** R.5 Skills: bars start at level 1; inventory comes from the integration catalog (connect later). */
export function SkillsStep({ payload, update }: StepProps) {
  const areas = payload.skillAreas ?? [];
  return (
    <div className="matrix-hatch-step">
      <h2>Skills</h2>
      <p className="matrix-rabbit-caption">Bars start at level 1 and fill only from measured results.</p>
      <ChipList items={areas} max={8} placeholder="Add a skill area" validate={(value) => value.length <= 40}
        onAdd={(value) => update({ skillAreas: [...areas, value] })} onRemove={(value) => update({ skillAreas: areas.filter((item) => item !== value) })} />
      <ul className="matrix-hatch-skill-bars">{areas.map((area) => <li key={area}><span>{area}</span><span>Level 1</span></li>)}</ul>
    </div>
  );
}

export const HATCH_AUTONOMY_STEPS = [
  { value: "ask_all", label: "Ask before everything" }, { value: "ask_risky", label: "Ask before risky" },
  { value: "act_report", label: "Act and report" }, { value: "full", label: "Full autonomy" },
] as const;

/** R.5b Environment: home computer, autonomy (4 steps) and daily budget ($0.50 steps, default $5). */
export function EnvironmentStep({ payload, update, work, rabbits = [] }: StepProps & { work: RabbitWorkEditor; rabbits?: readonly ReportsToRabbit[] }) {
  const budget = payload.dailyBudgetMicroUsd === undefined ? RABBIT_DEFAULT_BUDGET_MICRO_USD : payload.dailyBudgetMicroUsd;
  return (
    <div className="matrix-hatch-step">
      <h2>Environment</h2>
      <div className="matrix-hatch-field"><span>Home computer</span><p className="matrix-rabbit-caption">Runs on your Matrix computer · 24/7</p></div>
      <div className="matrix-hatch-options" role="radiogroup" aria-label="Autonomy">
        <span>Autonomy</span>
        {HATCH_AUTONOMY_STEPS.map((step) => (
          <button key={step.value} type="button" role="radio" aria-checked={(payload.autonomy ?? "ask_risky") === step.value}
            onClick={() => update({ autonomy: step.value })}>{step.label}</button>
        ))}
      </div>
      <label className="matrix-hatch-field">
        <span>Daily budget (USD)</span>
        <input type="number" min={0} step={0.5} value={budget === null ? "" : budget / 1_000_000} placeholder="No daily limit"
          onChange={(event) => {
            const raw = event.target.value;
            if (raw === "") { update({ dailyBudgetMicroUsd: null }); return; }
            const micro = Math.round(Number(raw) * 2) * (RABBIT_BUDGET_STEP_MICRO_USD);
            if (Number.isFinite(micro) && micro >= 0) update({ dailyBudgetMicroUsd: micro });
          }} />
      </label>
      <WorkHoursField value={payload.workHours ?? null} onChange={(workHours) => update({ workHours })} />
      <ReportsToField value={payload.reportsTo ?? null} rabbits={rabbits} onChange={(reportsTo) => update({ reportsTo })} />
      <RabbitWorkSection work={work} />
    </div>
  );
}
