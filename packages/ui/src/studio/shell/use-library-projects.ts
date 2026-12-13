import { useLayoutEffect, useState } from "react";
import { studioSidebarV1ScopeKey, type StudioSidebarV1ScopeRow } from "../model/sidebar-v1.js";
import type { LibraryProps } from "./LibraryContext.js";
import type { TabView } from "./TabBar.js";

// A project can have a registry entry before the computer reports a usable folder.
// Keep these previews in Library's window, never serialize them as live host tabs.
export function useLibraryProjects(host: LibraryProps) {
  const [opened, setOpened] = useState<string[]>([]);
  const [current, setCurrent] = useState<string | null>(null);
  const projects = host.model.sections.find((s) => s.id === "projects")?.rows ?? [];
  const computers = host.model.sections.find((s) => s.id === "computers")?.rows ?? [];
  const idFor = (row: StudioSidebarV1ScopeRow) => "library-project:" + studioSidebarV1ScopeKey(row.scope);
  const places = new Map<string, StudioSidebarV1ScopeRow>();
  const extras: TabView[] = [];
  for (const id of opened) {
    const row = projects.find((r) => idFor(r) === id);
    const scope = row?.scope;
    if (!row || scope?.kind !== "project") continue;
    const machine = computers.find((c) => c.scope.kind === "computer" && c.scope.id === scope.computerId);
    if (!machine?.computer) continue;
    places.set(id, row);
    extras.push({ id, kind: "project", title: row.label, computer: { ...machine.computer, name: machine.label } });
  }
  const live = JSON.stringify(extras.map((t) => t.id));
  useLayoutEffect(() => {
    if (opened.length !== extras.length) setOpened(extras.map((t) => t.id));
    if (current && !places.has(current)) setCurrent(null);
  }, [live, opened, current]);
  useLayoutEffect(() => {
    setCurrent(null);
  }, [host.activeId, host.disabled, host.account]);
  useLayoutEffect(() => {
    setOpened([]);
  }, [host.account]);
  const active = current && places.has(current) ? current : null;
  const props: LibraryProps = {
    ...host,
    tabs: [...host.tabs, ...extras],
    activeId: active ?? host.activeId,
    canOpen(scope) {
      return host.canOpen(scope) || scope.kind === "project";
    },
    openScope(scope) {
      if (scope.kind === "project" && !host.canOpen(scope)) {
        const id = "library-project:" + studioSidebarV1ScopeKey({...scope, kind:"project"});
        setOpened((old) => (old.includes(id) ? old : [...old, id]));
        setCurrent(id);
      } else {
        setCurrent(null);
        host.openScope(scope);
      }
    },
    onActivate(id) {
      if (places.has(id)) setCurrent(id);
      else {
        setCurrent(null);
        host.onActivate(id);
      }
    },
    onClose(id) {
      if (!places.has(id)) return host.onClose(id);
      setOpened((old) => old.filter((t) => t !== id));
      if (active === id) {
        const next = extras.filter((t) => t.id !== id).at(-1);
        setCurrent(next?.id ?? null);
        if (next) host.onSelect(places.get(next.id)!.scope);
      }
    },
    onOpen(row) {
      setCurrent(null);
      host.onOpen(row);
    },
    onNew() {
      setCurrent(null);
      host.onNew();
    },
    onNewChat() {
      setCurrent(null);
      host.onNewChat();
    },
    reorder(ids) {
      host.reorder?.(ids.filter((id) => !places.has(id)));
    },
  };
  return { props, places, project: active ? places.get(active) : undefined };
}
