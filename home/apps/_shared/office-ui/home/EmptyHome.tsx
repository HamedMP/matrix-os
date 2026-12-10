/**
 * The office empty states (Figma H.5 `3166:136426`): one icon, a headline, a
 * line naming the sources, one primary action, an optional second one, and
 * "or ask a rabbit to start one" when the app has a rabbit to ask.
 */
import { Rabbit } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

export interface EmptyHomeAction {
  label: string;
  icon?: ReactNode;
  /** `false` means the host refused (for example Settings could not open): the home then says so and names the manual way. */
  onClick: () => void | boolean;
}

export interface EmptyHomeProps {
  icon: ReactNode;
  headline: string;
  description: string;
  primary: EmptyHomeAction;
  secondary?: EmptyHomeAction;
  /** The app's Ask a rabbit composer, opened and focused from the pill; the pill is hidden without it (no AI access). */
  rabbit?: ReactNode;
  rabbitDisabled?: boolean;
  disabled?: boolean;
  /** A line under the actions that always names the manual way, e.g. where in Settings to connect an account. */
  hint?: string;
}

export function EmptyHome({ icon, headline, description, primary, secondary, rabbit, rabbitDisabled, disabled, hint }: EmptyHomeProps) {
  const [refused, setRefused] = useState(false);
  const [asking, setAsking] = useState(false);
  const composer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (asking) composer.current?.querySelector<HTMLElement>("input, textarea")?.focus();
  }, [asking]);
  return (
    <div className="oui-empty-home" role="region" aria-label={headline}>
      <span className="oui-empty-home__icon" aria-hidden="true">{icon}</span>
      <h2 className="oui-empty-home__headline">{headline}</h2>
      <p className="oui-empty-home__description">{description}</p>
      <div className="oui-empty-home__actions">
        <button type="button" className="oui-button oui-button--primary" onClick={() => setRefused(primary.onClick() === false)} disabled={disabled}>{primary.icon}{primary.label}</button>
        {secondary && <button type="button" className="oui-button" onClick={() => { secondary.onClick(); }} disabled={disabled}>{secondary.icon}{secondary.label}</button>}
      </div>
      {refused ? (
        <p className="oui-empty-home__hint" role="alert">Settings couldn&apos;t be opened from here. {hint ?? ""}</p>
      ) : hint && <p className="oui-empty-home__hint">{hint}</p>}
      {rabbit && (asking ? <div ref={composer} className="oui-empty-home__composer">{rabbit}</div> : (
        <button type="button" className="oui-empty-home__rabbit" onClick={() => setAsking(true)} disabled={disabled || rabbitDisabled}>
          <Rabbit size={18} aria-hidden="true" /> or ask a rabbit to start one
        </button>
      ))}
    </div>
  );
}
