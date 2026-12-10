import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Clock, Rabbit } from "lucide-react";
import type { OnboardingStepProps } from "./onboarding-steps.js";

export type FirstRoutineDestination = "desktop" | "telegram" | "whatsapp";

export interface FirstRabbitChoices {
  time: string;
  destinations: FirstRoutineDestination[];
  boldness: number;
  initiative: number;
}

export interface FirstRabbitStepProps extends OnboardingStepProps {
  rabbit: { name: string; role: string; computer: string; image?: string; speakingStyle?: string };
  routineTitle: string;
  initial: FirstRabbitChoices;
  available: readonly FirstRoutineDestination[];
  renderPreview(choices: FirstRabbitChoices): ReactNode;
  /** The selected-computer producer owns idempotent hatch and routine writes. */
  onHatch(choices: FirstRabbitChoices): Promise<void>;
}

const DESTINATIONS: ReadonlyArray<[FirstRoutineDestination, string]> = [
  ["desktop", "Desktop"], ["telegram", "Telegram"], ["whatsapp", "WhatsApp"],
];
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

/** C7. The registered step supplies the preview and an explicit Hatch action. */
export function FirstRabbitStep({ rabbit, routineTitle, initial, available, renderPreview, onHatch, onDone }: FirstRabbitStepProps) {
  const [choices, setChoices] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [hatched, setHatched] = useState(false);
  const [failed, setFailed] = useState(false);
  const inFlight = useRef(false);
  const active = useRef(true);
  const timeControl = useRef<HTMLInputElement>(null);
  const confirmed = { ...choices, destinations: choices.destinations.filter(destination => available.includes(destination)) };
  const ready = TIME.test(choices.time) && confirmed.destinations.length > 0;

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  const toggle = (id: FirstRoutineDestination) => {
    setChoices(current => ({
      ...current,
      destinations: current.destinations.includes(id) ? current.destinations.filter(destination => destination !== id) : [...current.destinations, id],
    }));
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (hatched) { onDone(); return; }
    if (!ready || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setFailed(false);
    try {
      await onHatch(confirmed);
      if (active.current) setHatched(true);
    } catch (failure: unknown) {
      console.warn("[brain] first rabbit setup failed:", failure instanceof Error ? failure.name : typeof failure);
      if (active.current) setFailed(true);
      return;
    } finally {
      inFlight.current = false;
      if (active.current) setBusy(false);
    }
    if (active.current) onDone();
  };

  return (
    <div className="her-stage her-stage--hatch">
      <h1 className="her-title">Meet {rabbit.name}, your first rabbit</h1>
      <form className="her-hatch" onSubmit={event => { void submit(event); }}>
        <section className="her-card her-hatch__rabbit" aria-label="First rabbit">
          <div className="her-hatch__avatar" aria-hidden="true">{rabbit.image ? <img src={rabbit.image} alt="" /> : <Rabbit size={84} />}</div>
          <h2>{rabbit.name}</h2>
          <p className="her-subtitle">{rabbit.role} · {rabbit.computer}</p>
          <ul className="her-hatch__traits" aria-label="Rabbit traits">
            <li>{choices.boldness < 50 ? "Careful" : "Bold"}</li>
            {rabbit.speakingStyle && <li>{rabbit.speakingStyle}</li>}
            <li>{choices.initiative < 50 ? "Asks first" : "Just does it"}</li>
          </ul>
          <fieldset className="her-hatch__sliders" disabled={busy || hatched}>
            <label><span>Careful</span><span>Bold</span><input type="range" min={0} max={100} value={choices.boldness} aria-label="Careful to bold" onChange={event => setChoices(current => ({ ...current, boldness: Number(event.target.value) }))} /></label>
            <label><span>Asks first</span><span>Just does it</span><input type="range" min={0} max={100} value={choices.initiative} aria-label="Asks first to just does it" onChange={event => setChoices(current => ({ ...current, initiative: Number(event.target.value) }))} /></label>
          </fieldset>
          {busy && <p className="her-notice" role="status">Setting up {rabbit.name} and the routine…</p>}
        </section>
        <section className="her-card her-hatch__routine" aria-label="First routine">
          <div className="her-column__label">First routine</div>
          <h2>{routineTitle}</h2>
          <label className="her-hatch__time"><Clock size={15} aria-hidden="true" /> Every day at
            <input ref={timeControl} type="time" required value={choices.time} disabled={busy || hatched}
              onChange={event => setChoices(current => ({ ...current, time: event.target.value }))} />
          </label>
          <div className="her-hatch__destinations" role="group" aria-label="Send to">
            <span>Send to</span>
            {DESTINATIONS.map(([id, label]) => (
              <button type="button" className="her-pill" key={id} disabled={busy || hatched || !available.includes(id)}
                aria-pressed={confirmed.destinations.includes(id)} onClick={() => toggle(id)}>{label}</button>
            ))}
          </div>
          <div className="her-column__label">Preview</div>
          <div className="her-hatch__preview">{renderPreview(confirmed)}</div>
          {failed && <p className="her-error" role="alert">Couldn't finish setting up {rabbit.name}. Try again.</p>}
          <div className="her-hatch__actions">
            <button type="submit" className="her-button her-button--primary" disabled={busy || (!hatched && !ready)}>{hatched ? "Continue" : `Hatch ${rabbit.name} and start`}</button>
            {!hatched && <button type="button" className="her-button her-button--ghost" disabled={busy} onClick={() => timeControl.current?.focus()}>Change</button>}
          </div>
        </section>
      </form>
    </div>
  );
}
