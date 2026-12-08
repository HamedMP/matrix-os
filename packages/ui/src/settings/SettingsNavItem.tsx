import type { SettingsPage } from "./registry.js";
import { prefetchSettingsPage } from "./page-loader.js";

function Badge({ page }: { page: SettingsPage & { badge: () => string | null } }) {
  const text = page.badge();
  return text ? <span className="mx-settings-nav__badge">{text}</span> : null;
}

/** One nav row (Figma component 3032:521): icon, label, optional badge; prefetches on hover/focus. */
export function SettingsNavItem({ page, active, onSelect }: {
  page: SettingsPage;
  active: boolean;
  onSelect(id: string): void;
}) {
  const Icon = page.icon;
  const prefetch = () => prefetchSettingsPage(page);
  return (
    <button
      type="button"
      className="mx-settings-nav__item"
      data-active={active ? "true" : undefined}
      aria-current={active ? "page" : undefined}
      onClick={() => onSelect(page.id)}
      onMouseEnter={prefetch}
      onFocus={prefetch}
    >
      <Icon className="mx-settings-nav__icon" />
      <span className="mx-settings-nav__label">{page.label}</span>
      {page.badge ? <Badge page={page as SettingsPage & { badge: () => string | null }} /> : null}
    </button>
  );
}
