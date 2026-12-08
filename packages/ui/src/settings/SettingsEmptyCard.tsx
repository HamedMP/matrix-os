import type { ComponentType } from "react";

/**
 * The L6.7 list empty state (Figma 3185:130865): the card keeps its title and
 * shows an icon, a headline, a description and one main action (LC-12).
 */
export function SettingsEmptyCard({ title, icon: Icon, headline, description, action }: {
  title: string;
  icon: ComponentType<{ className?: string }>;
  headline: string;
  description: string;
  action?: { label: string; onClick(): void };
}) {
  return (
    <section className="mx-settings-card">
      <h3 className="mx-settings-card__title">{title}</h3>
      <div className="mx-settings-empty">
        <Icon className="mx-settings-empty__icon" />
        <p className="mx-settings-empty__headline">{headline}</p>
        <p className="mx-settings-empty__description">{description}</p>
        {action ? (
          <button type="button" className="mx-settings-empty__action" onClick={action.onClick}>{action.label}</button>
        ) : null}
      </div>
    </section>
  );
}
