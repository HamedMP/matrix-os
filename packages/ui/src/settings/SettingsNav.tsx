import { useState } from "react";
import { SETTINGS_GROUPS, matchesSettingsSearch, type SettingsGroupId, type SettingsPage } from "./registry.js";
import { SettingsNavItem } from "./SettingsNavItem.js";

/**
 * Grouped Settings nav (Figma 3097:52021, 3g.1): a search box, then each
 * group with its count. The active page's group starts open; the others
 * collapse to a header the owner can open.
 */
export function SettingsNav({ pages, activeId, onSelect }: {
  pages: readonly SettingsPage[];
  activeId: string | null;
  onSelect(id: string): void;
}) {
  const [query, setQuery] = useState("");
  const activeGroup = pages.find((page) => page.id === activeId)?.group ?? null;
  const [openGroups, setOpenGroups] = useState<readonly SettingsGroupId[]>([]);
  const searching = query.trim().length > 0;
  const matches = pages.filter((page) => matchesSettingsSearch(page, query));
  const toggle = (group: SettingsGroupId) => setOpenGroups((current) => (
    current.includes(group) ? current.filter((id) => id !== group) : [...current, group]
  ));
  return (
    <nav className="mx-settings-nav" aria-label="Settings">
      <input
        type="search"
        className="mx-settings-nav__search"
        aria-label="Search settings"
        placeholder="Search settings"
        value={query}
        onChange={(event) => setQuery(event.target.value.slice(0, 80))}
      />
      {searching && matches.length === 0 ? <p className="mx-settings-nav__none">No settings match “{query.trim()}”.</p> : null}
      {SETTINGS_GROUPS.map((group) => {
        const inGroup = matches.filter((page) => page.group === group.id);
        if (inGroup.length === 0) return null;
        const open = searching || group.id === activeGroup || openGroups.includes(group.id);
        return (
          <section key={group.id} className="mx-settings-nav__group">
            <button
              type="button"
              className="mx-settings-nav__group-head"
              aria-expanded={open}
              onClick={() => toggle(group.id)}
            >
              <span>{group.label}</span>
              <span className="mx-settings-nav__count">{inGroup.length}</span>
            </button>
            {open ? inGroup.map((page) => (
              <SettingsNavItem key={page.id} page={page} active={page.id === activeId} onSelect={onSelect} />
            )) : null}
          </section>
        );
      })}
    </nav>
  );
}
