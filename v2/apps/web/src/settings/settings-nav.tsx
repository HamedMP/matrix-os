import type { Computer } from "@mos/contracts";
import { SearchInput } from "@mos/ui/components/search-field";
import { Link } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { SectionHeader, SidebarRow } from "@mos/ui/components/sidebar-row";
import { StatusDot } from "@mos/ui/components/status";
import { useState, type Ref } from "react";

import { computerIcon, computerMeta, computerStatus } from "../labels";
import { useSettingsScope } from "../settings-scope";
import { useWorld } from "../world";
import { pageIcons } from "./icons";
import { searchSettings, settingsGroups, settingsPages, type SearchResult } from "./pages";
import { openComputerSettings, openSettingsPage, setSettingsQuery, useSettingsPage, useSettingsQuery } from "./state";

const ComputerRow = ({ computer, selected }: { readonly computer: Computer; readonly selected: boolean }) => (
  <SidebarRow
    icon={computerIcon(computer)}
    label={computer.name}
    selected={selected}
    onClick={() => openComputerSettings(computer.id)}
    meta={
      <>
        <StatusDot status={computerStatus(computer)} />
        {computerMeta(computer)}
      </>
    }
  />
);

const useOpenResult = () => {
  const world = useWorld();
  const scope = useSettingsScope();
  const home =
    world.computers.find((computer) => computer.id === scope) ??
    world.computers.find((computer) => computer.isThisComputer) ??
    world.computers[0];
  const open = (result: SearchResult) => {
    setSettingsQuery("");
    if (result.target !== "computer") openSettingsPage(result.target, result.entryId);
    else if (home) openComputerSettings(home.id, result.entryId);
  };
  return { home, open };
};

const Results = ({ query }: { readonly query: string }) => {
  const world = useWorld();
  const { home, open } = useOpenResult();
  const needle = query.trim().toLowerCase();
  const computers = world.computers.filter((computer) => computer.name.toLowerCase().includes(needle));
  const results = searchSettings(query);

  if (computers.length === 0 && results.length === 0) {
    return <p className="px-2 py-3 text-small text-muted-foreground">No settings match “{query.trim()}”.</p>;
  }
  return (
    <div role="list" aria-label="Matching settings" className="flex flex-col gap-0.5">
      {computers.map((computer) => (
        <span role="listitem" key={computer.id} className="contents">
          <ComputerRow computer={computer} selected={false} />
        </span>
      ))}
      {results.map((result) => (
        <SidebarRow
          key={`${result.target}:${result.entryId ?? "page"}`}
          role="listitem"
          icon={result.target !== "computer" ? pageIcons[result.target] : home ? computerIcon(home) : null}
          label={result.label}
          meta={result.target === "computer" ? home?.name : result.entryId ? result.page : undefined}
          onClick={() => open(result)}
        />
      ))}
    </div>
  );
};

type SectionId = "computers" | (typeof settingsGroups)[number]["id"];

export const SettingsNav = ({ searchRef }: { readonly searchRef?: Ref<HTMLInputElement> }) => {
  const world = useWorld();
  const scope = useSettingsScope();
  const page = useSettingsPage();
  const query = useSettingsQuery();
  const [closed, setClosed] = useState<readonly SectionId[]>([]);
  const toggle = (id: SectionId) =>
    setClosed((current) => (current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]));
  const isOpen = (id: SectionId) => !closed.includes(id);

  const { open } = useOpenResult();
  const runFirst = () => {
    const [first] = searchSettings(query);
    if (first) open(first);
  };

  return (
    <>
      <div className="pb-2">
        <SearchInput
          ref={searchRef}
          label="Search settings"
          placeholder="Search settings"
          {...(searchRef ? { shortcut: "⌘K" } : {})}
          value={query}
          onValueChange={setSettingsQuery}
          onKeyDown={(event) => {
            if (event.key === "Escape" && query) {
              event.preventDefault();
              setSettingsQuery("");
            } else if (event.key === "Enter") runFirst();
          }}
        />
      </div>
      {query.trim() ? (
        <Results query={query} />
      ) : (
        <>
          <SectionHeader
            label="Computers"
            count={world.computers.length}
            expanded={isOpen("computers")}
            onToggle={() => toggle("computers")}
          />
          {isOpen("computers")
            ? world.computers.map((computer) => (
                <ComputerRow key={computer.id} computer={computer} selected={computer.id === scope} />
              ))
            : null}
          {isOpen("computers") ? (
            <SidebarRow icon={<Plus />} label="Add computer…" render={<Link to="/computers/add" />} />
          ) : null}
          {settingsGroups.map((group) => (
            <div key={group.id} className="flex flex-col gap-0.5 pt-1.5">
              <SectionHeader
                label={group.label}
                count={group.pages.length}
                expanded={isOpen(group.id)}
                onToggle={() => toggle(group.id)}
              />
              {isOpen(group.id)
                ? group.pages.map((id) => (
                    <SidebarRow
                      key={id}
                      icon={pageIcons[id]}
                      label={settingsPages[id].title}
                      selected={scope === null && page === id}
                      onClick={() => openSettingsPage(id)}
                    />
                  ))
                : null}
            </div>
          ))}
        </>
      )}
    </>
  );
};
