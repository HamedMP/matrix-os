import { useState, type ReactNode } from "react";
import { SETTINGS_GROUPS, matchesSettingsSearch, type SettingsGroupId, type SettingsPage } from "./registry.js";
import { SettingsNavItem } from "./SettingsNavItem.js";
import { SidebarSearch } from "../studio/primitives/SidebarSearch.js";

/**
 * Grouped Settings nav (Figma 3097:52021, 3g.1): a search box, then each
 * group with its count. The active page's group starts open; the others
 * collapse to a header the owner can open.
 */
export function SettingsNav({ pages, activeId, onSelect, footer, studioSearch = false }: {
  pages: readonly SettingsPage[];
  activeId: string | null;
  onSelect(id: string): void;
  footer?: ReactNode;
  /** In Studio's sidebar (Figma 3g.1): the Studio sidebar search field instead of a bordered input. */
  studioSearch?: boolean;
}) {
  const [query, setQuery] = useState("");
  const activeGroup = pages.find((page) => page.id === activeId)?.group ?? null;
  // The active page's group starts open; any group, including that one, can be closed.
  const [opened, setOpened] = useState<readonly SettingsGroupId[]>([]);
  const [closed, setClosed] = useState<readonly SettingsGroupId[]>([]);
  const searching = query.trim().length > 0;
  const matches = pages.filter((page) => matchesSettingsSearch(page, query));
  const isOpen = (group: SettingsGroupId) => searching
    || opened.includes(group) || (group === activeGroup && !closed.includes(group));
  const toggle = (group: SettingsGroupId) => {
    if (isOpen(group)) {
      setOpened((current) => current.filter((id) => id !== group));
      setClosed((current) => (current.includes(group) ? current : [...current, group]));
    } else {
      setClosed((current) => current.filter((id) => id !== group));
      setOpened((current) => [...current, group]);
    }
  };
  return (
    <nav className="mx-settings-nav" aria-label="Settings">
      {studioSearch ? (
        <SidebarSearch value={query} onChange={(value) => setQuery(value.slice(0, 80))} placeholder="Search settings" shortcut="" />
      ) : (
        <input
          type="search"
          className="mx-settings-nav__search"
          aria-label="Search settings"
          placeholder="Search settings"
          value={query}
          onChange={(event) => setQuery(event.target.value.slice(0, 80))}
        />
      )}
      {searching && matches.length === 0 ? <p className="mx-settings-nav__none">No settings match “{query.trim()}”.</p> : null}
      {SETTINGS_GROUPS.map((group) => {
        const inGroup = matches.filter((page) => page.group === group.id);
        if (inGroup.length === 0) return null;
        const open = isOpen(group.id);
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
      {footer ? <div className="mx-settings-nav__footer">{footer}</div> : null}
    </nav>
  );
}
