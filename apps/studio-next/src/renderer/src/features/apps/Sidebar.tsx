import { Plus, Store } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useClient } from "@/platform/client";
import { notify } from "@/platform/notifications";
import { registry } from "@/platform/registry";
import { shellContext } from "@/platform/shell-context";
import { useWorkspace } from "@/platform/workspace";
import { runCommand } from "@/shell/commands";
import { Overline, SearchField, SidebarItem } from "@matrix-os/studio-ui";
import type { ComputerApp } from "./api";
import { AppIcon } from "./AppIcon";
import { appTabId, focusOnRailEnter, KIND, openApp, openStore } from "./actions";
import { groupComputerApps } from "./model";
import { useApps } from "./store";

/** Apps sidebar (79.1 `3188:200507`): search, New app, Matrix Store, recently used, then the apps on this computer. */
export function AppsSidebar() {
  const client = useClient();
  const apps = useApps((state) => state.apps);
  const status = useApps((state) => state.status);
  const recents = useApps((state) => state.recents);
  const activeId = useWorkspace((state) => state.activeTabId);
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const ctx = () => shellContext(client);

  useEffect(() => { void useApps.getState().refresh(); }, []);
  useEffect(() => { focusOnRailEnter(shellContext(client)); }, [client]);

  const groups = groupComputerApps(apps, query);
  const recentApps = query ? [] : recents.flatMap((slug) => apps.filter((app) => app.slug === slug));
  const open = (app: ComputerApp) => {
    if (!openApp(ctx(), app)) notify({ id: "apps-open", tone: "error", title: `${app.name} can’t open here` });
  };
  const row = (app: ComputerApp, key: string) => (
    <SidebarItem
      key={key}
      lead={<AppIcon slug={app.icon} name={app.name} />}
      label={app.name}
      selected={activeId === appTabId(app.slug)}
      onClick={() => open(app)}
    />
  );
  const newApp = () => {
    // Apps are made by the agent: New app starts a chat that builds one.
    const command = registry.commands.find((candidate) => candidate.id === "chat.new");
    if (command) runCommand(command, ctx());
  };

  return (
    <div className="flex h-full flex-col gap-px overflow-y-auto px-2 pt-0.5 pb-2">
      <SearchField
        ref={search}
        placeholder="Search apps"
        aria-label="Search apps"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && groups.apps.length + groups.games.length === 1) open([...groups.apps, ...groups.games][0]!);
          if (event.key === "Escape") { setQuery(""); search.current?.blur(); }
        }}
        className="shrink-0"
      />
      <SidebarItem icon={Plus} label="New app" meta="opens the agent" onClick={newApp} />
      <SidebarItem icon={Store} label="Matrix Store" meta="browse and install" selected={activeId === KIND.store} onClick={() => openStore(ctx())} />

      {recentApps.length ? <Section label="Recently used">{recentApps.map((app) => row(app, `recent-${app.slug}`))}</Section> : null}
      {groups.apps.length ? <Section label="On this computer">{groups.apps.map((app) => row(app, app.slug))}</Section> : null}
      {groups.games.length ? <Section label="Games">{groups.games.map((app) => row(app, app.slug))}</Section> : null}
      {status === "error" && apps.length === 0 ? <span className="type-small px-2 py-1.5 text-text-faint">Apps didn’t load. They retry when you come back.</span> : null}
      {query && groups.apps.length + groups.games.length === 0 ? <span className="type-small px-2 py-1.5 text-text-faint">No app matches “{query}”.</span> : null}
    </div>
  );
}

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-px">
      <Overline className="px-2 pt-2.5 pb-1">{label}</Overline>
      {children}
    </div>
  );
}
