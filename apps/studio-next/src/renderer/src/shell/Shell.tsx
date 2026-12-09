import { X } from "lucide-react";
import { useClient } from "@/platform/client";
import { registry } from "@/platform/registry";
import { useThemeController } from "@/platform/theme";
import { useWorkspace } from "@/platform/workspace";
import { IconButton } from "@matrix-os/studio-ui";
import { CommandPalette } from "./CommandPalette";
import { useCommandKeys } from "./commands";
import { ConfirmHost } from "./confirm";
import { NotificationStack } from "./NotificationStack";
import { Rail } from "./Rail";
import { StatusBar } from "./StatusBar";
import { TabBar } from "./TabBar";
import { Titlebar } from "./Titlebar";

const LEFT_WIDTH = 300;

/**
 * The app frame (Figma 3b.13 / 3b.1 / 4.1): chrome with titlebar, rail and sidebar on the
 * left, the rounded main card (tab bar + workspace + optional right panel) on the right,
 * the status bar across the bottom. Hiding the sidebar keeps the titlebar across the top.
 */
export function Shell() {
  const client = useClient();
  useThemeController();
  useCommandKeys(client);
  const sidebarOpen = useWorkspace((state) => state.sidebarOpen);

  return (
    <div className="flex h-full flex-col bg-surface-chrome">
      {sidebarOpen ? (
        <div className="flex min-h-0 flex-1">
          <div className="flex h-full shrink-0 flex-col" style={{ width: LEFT_WIDTH }}>
            <Titlebar width={LEFT_WIDTH} />
            <div className="flex min-h-0 flex-1">
              <Rail />
              <SidebarHost />
            </div>
          </div>
          <MainCard />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <Titlebar width="full" />
          <div className="flex min-h-0 flex-1">
            <Rail />
            <MainCard flushTop />
          </div>
        </div>
      )}
      <StatusBar />
      <NotificationStack />
      <CommandPalette />
      {registry.overlays.map((Overlay, index) => <Overlay key={index} />)}
      <ConfirmHost />
    </div>
  );
}

function SidebarHost() {
  const rail = useWorkspace((state) => state.rail);
  const feature = registry.features.find((candidate) => candidate.id === rail);
  const Sidebar = feature?.sidebar;
  return (
    <aside aria-label={`${feature?.rail?.label ?? "Studio"} sidebar`} className="flex h-full w-[260px] min-w-0 shrink-0 flex-col">
      {Sidebar ? <Sidebar /> : null}
    </aside>
  );
}

const useTakeover = () => useWorkspace((state) => registry.features.find((feature) => feature.id === state.rail)?.takeover === true);

function MainCard({ flushTop = false }: { flushTop?: boolean }) {
  const takeover = useTakeover();
  return (
    <main className={`flex h-full min-w-0 flex-1 flex-col pr-1.5 ${flushTop ? "" : "pt-1.5"}`}>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border-default bg-surface-base">
        {takeover ? null : <TabBar />}
        <div className="flex min-h-0 flex-1">
          <Workspace />
          {takeover ? null : <RightPanel />}
        </div>
      </div>
    </main>
  );
}

function Workspace() {
  const tabs = useWorkspace((state) => state.tabs);
  const activeTabId = useWorkspace((state) => state.activeTabId);
  const rail = useWorkspace((state) => state.rail);
  const home = registry.features.find((feature) => feature.id === rail)?.home
    ?? registry.features.find((feature) => feature.id === "studio")?.home;
  const Home = home;
  const takeover = useTakeover();
  return (
    <div className="relative flex min-w-0 flex-1 flex-col bg-surface-base">
      {/* Every open tab stays mounted (terminals keep their sockets); only the active one shows. */}
      {tabs.map((tab) => {
        const surface = registry.surfaces.get(tab.kind);
        const active = tab.id === activeTabId && !takeover;
        const Surface = surface?.component;
        return (
          <section key={tab.id} role="tabpanel" aria-label={tab.title} hidden={!active} className="min-h-0 flex-1 flex-col data-[on=true]:flex" data-on={active}>
            {Surface ? <Surface tab={tab} active={active} /> : <MissingSurface kind={tab.kind} />}
          </section>
        );
      })}
      {(takeover || !activeTabId) && Home ? <Home /> : null}
    </div>
  );
}

function MissingSurface({ kind }: { kind: string }) {
  return (
    <div className="flex flex-1 items-center justify-center">
      <span className="type-small text-text-muted">Nothing renders “{kind}” tabs yet.</span>
    </div>
  );
}

function RightPanel() {
  const panelId = useWorkspace((state) => state.rightPanel);
  const toggle = useWorkspace((state) => state.toggleRightPanel);
  if (!panelId) return null;
  const panel = registry.rightPanels.find((candidate) => candidate.id === panelId) ?? registry.rightPanels[0];
  const Panel = panel?.component;
  return (
    <aside aria-label={panel?.title ?? "Panel"} className="flex w-[320px] shrink-0 flex-col border-l border-border-default bg-surface-base">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border-default pr-1.5 pl-3">
        <span className="type-small-medium min-w-0 flex-1 truncate text-text-primary">{panel?.title ?? "Details"}</span>
        <IconButton icon={X} label="Close panel" onClick={() => toggle()} />
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {Panel ? <Panel /> : <div className="type-small p-3 text-text-muted">Nothing to show here yet.</div>}
      </div>
    </aside>
  );
}
