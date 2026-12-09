import type { ReactNode } from "react";

/** A titled group of rows (3g.1 grouped cards). */
export function SettingsCard({ title, description, action, children }: {
  title?: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="mx-settings-card">
      {title ? (
        <header className="mx-settings-card__head">
          <div>
            <h3 className="mx-settings-card__title">{title}</h3>
            {description ? <p className="mx-settings-card__description">{description}</p> : null}
          </div>
          {action ?? null}
        </header>
      ) : null}
      <div className="mx-settings-card__body">{children}</div>
    </section>
  );
}

/** One settings row (Figma component 3032:495): label and help on the left, the control on the right. */
export function SettingsRow({ label, description, control }: {
  label: string;
  description?: string;
  control?: ReactNode;
}) {
  return (
    <div className="mx-settings-row">
      <div className="mx-settings-row__text">
        <span className="mx-settings-row__label">{label}</span>
        {description ? <span className="mx-settings-row__description">{description}</span> : null}
      </div>
      {control ? <div className="mx-settings-row__control">{control}</div> : null}
    </div>
  );
}
