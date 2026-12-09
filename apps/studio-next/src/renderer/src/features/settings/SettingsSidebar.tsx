import { ArrowLeft } from "lucide-react";
import { useRef, type KeyboardEvent } from "react";
import { Icon, SearchField, SettingsNavItem } from "@matrix-os/studio-ui";
import { NAV, searchPages, type NavGroup } from "./nav";
import { leaveSettings, useSettings } from "./store";

/** Settings nav (Figma `3099:53761`): Back to app, Search settings, six groups; the open group follows the page. */
export function SettingsSidebar() {
  const query = useSettings((state) => state.query);
  const setQuery = useSettings((state) => state.setQuery);
  const open = useSettings((state) => state.open);
  const list = useRef<HTMLDivElement>(null);
  const results = searchPages(query);

  // Arrow keys move between nav rows; Home/End jump to the ends.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const rows = [...(list.current?.querySelectorAll<HTMLButtonElement>("[data-nav-row]") ?? [])];
    if (rows.length === 0) return;
    event.preventDefault();
    const at = rows.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1
      : event.key === "ArrowDown" ? Math.min(rows.length - 1, at + 1) : Math.max(0, at - 1);
    rows[next]?.focus();
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-0.5 px-2 pt-0.5 pb-2">
      <button type="button" onClick={leaveSettings} className="group flex h-[30px] shrink-0 items-center gap-2 rounded-md px-2 text-left">
        <span className="flex size-6 items-center justify-center rounded-md text-text-muted group-hover:bg-sidebar-hover group-hover:text-text-primary">
          <Icon icon={ArrowLeft} size={14} />
        </span>
        <span className="type-body text-text-primary">Back to app</span>
      </button>
      <SearchField
        aria-label="Search settings"
        placeholder="Search settings"
        className="shrink-0"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && query) { event.stopPropagation(); setQuery(""); }
          if (event.key === "Enter" && results[0]) open(results[0].id);
          if (event.key === "ArrowDown") { event.preventDefault(); list.current?.querySelector<HTMLButtonElement>("[data-nav-row]")?.focus(); }
        }}
      />
      <div ref={list} role="navigation" aria-label="Settings" onKeyDown={onKeyDown} className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto [scrollbar-width:none]">
        {query.trim() ? (
          results.length ? (
            <div className="flex flex-col gap-px pt-2">
              {results.map((page) => <PageRow key={page.id} page={page} />)}
            </div>
          ) : (
            <p className="type-small m-0 px-2 pt-3 text-text-muted">No settings match “{query.trim()}”.</p>
          )
        ) : (
          NAV.map((group) => <Group key={group.id} group={group} />)
        )}
      </div>
    </div>
  );
}

function Group({ group }: { group: NavGroup }) {
  const openGroup = useSettings((state) => state.openGroup);
  const toggleGroup = useSettings((state) => state.toggleGroup);
  const expanded = openGroup === group.id;
  return (
    <section aria-label={group.label} className="flex flex-col gap-px">
      <button
        type="button"
        data-nav-row
        aria-expanded={expanded}
        onClick={() => toggleGroup(group.id)}
        className="flex h-[26px] w-full items-center gap-1.5 rounded-sm px-2 pt-2 pb-0.5 text-left"
      >
        <span className="type-overline text-text-faint">{group.label}</span>
        <span className="min-w-0 flex-1" />
        <span className="type-caption text-text-faint">{group.pages.length}</span>
      </button>
      {expanded ? group.pages.map((page) => <PageRow key={page.id} page={page} />) : null}
    </section>
  );
}

function PageRow({ page }: { page: (typeof NAV)[number]["pages"][number] }) {
  const current = useSettings((state) => state.page);
  const open = useSettings((state) => state.open);
  return (
    <SettingsNavItem
      data-nav-row
      label={page.label}
      icon={page.icon}
      {...(page.tag ? { tag: page.tag } : {})}
      selected={current === page.id}
      onClick={() => open(page.id)}
    />
  );
}
