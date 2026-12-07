// SPIKE (ENG-732, spec 2770): Studio prototype — one calm window with a rail,
// a projects/terminals sidebar, pill tabs and a status bar, mounting the real
// panes through TabPane. Throwaway quality; the real build follows the spec.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Folder, Globe2, LayoutGrid, MessageSquare, Monitor, Plus, Search, Settings, SquareTerminal, X } from "@renderer/lib/hugeicons";
import { useTabs, type Tab } from "../../stores/tabs";
import { useBoard } from "../../stores/board";
import { useConnection } from "../../stores/connection";
import { useShellSessions, type ShellSessionSummary, type ShellVisualStatus } from "../../stores/shell-sessions";
import { useStudioSpike } from "../../stores/studio-spike";
import { useUi } from "../../stores/ui";
import { TabErrorBoundary, TabPane } from "../mission-control/TabContent";
import { StudioPresentationContext } from "./studio-context";
import "./studio.css";

const STATUS_COLOR: Record<ShellVisualStatus, string> = {
  running: "var(--info)",
  waiting: "var(--warning)",
  finished: "var(--success)",
  idle: "color-mix(in srgb, var(--text-tertiary) 55%, transparent)",
};

function sessionStatus(session: ShellSessionSummary): ShellVisualStatus {
  return session.agentVisualStatus ?? session.visualStatus ?? "idle";
}

function StatusDot({ status }: { status: ShellVisualStatus }) {
  return <span className="studio-dot" data-status={status} style={{ background: STATUS_COLOR[status] }} aria-label={status} />;
}

function RailButton({ label, active, onClick, children }: { label: string; active?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className="studio-rail-button" data-active={active || undefined} aria-label={label} title={label} onClick={onClick}>
      {children}
    </button>
  );
}

function SidebarRow({ icon, label, meta, active, onClick, trailing }: {
  icon: ReactNode; label: string; meta?: string; active?: boolean; onClick: () => void; trailing?: ReactNode;
}) {
  return (
    <button type="button" className="studio-row" data-active={active || undefined} onClick={onClick} title={label}>
      <span className="studio-row-icon">{icon}</span>
      <span className="studio-row-label">{label}</span>
      {meta ? <span className="studio-row-meta">{meta}</span> : null}
      {trailing}
    </button>
  );
}

function tabIcon(tab: Tab): ReactNode {
  switch (tab.kind) {
    case "terminal":
    case "terminals": return <SquareTerminal size={13} />;
    case "chat":
    case "work": return <MessageSquare size={13} />;
    case "project":
    case "projects": return <Folder size={13} />;
    case "settings": return <Settings size={13} />;
    case "browser": return <Globe2 size={13} />;
    default: return <LayoutGrid size={13} />;
  }
}

export default function StudioShell() {
  const tabs = useTabs((s) => s.tabs);
  const activeTabId = useTabs((s) => s.activeTabId);
  const projects = useBoard((s) => s.projects);
  const sessions = useShellSessions((s) => s.sessions);
  const api = useConnection((s) => s.api);
  const handle = useConnection((s) => s.handle);
  const setEnabled = useStudioSpike((s) => s.setEnabled);
  const [filter, setFilter] = useState("");

  useEffect(() => {
    if (!api) return;
    void useShellSessions.getState().load(api);
    const timer = window.setInterval(() => { void useShellSessions.getState().load(api); }, 20_000);
    return () => window.clearInterval(timer);
  }, [api]);

  // Studio always shows something: open Chat when no tab is open.
  useEffect(() => {
    if (tabs.length === 0) useTabs.getState().openTab({ kind: "chat", title: "Chat", closable: false });
  }, [tabs.length]);

  const open = (spec: Parameters<ReturnType<typeof useTabs.getState>["openTab"]>[0]) => useTabs.getState().openTab(spec);
  const activeTab = tabs.find((tab) => tab.id === activeTabId);
  const query = filter.trim().toLowerCase();
  const visibleProjects = useMemo(() => projects.filter((p) => !query || p.name.toLowerCase().includes(query)).slice(0, 40), [projects, query]);
  const visibleSessions = useMemo(() => sessions.filter((s) => s.status !== "exited" && (!query || s.name.toLowerCase().includes(query))).slice(0, 60), [sessions, query]);
  const working = sessions.filter((s) => sessionStatus(s) === "running").length;
  const waiting = sessions.filter((s) => sessionStatus(s) === "waiting").length;

  const newTerminal = async () => {
    if (!api) return;
    const created = await useShellSessions.getState().create(api);
    if (created) open({ kind: "terminal", sessionName: created.name, title: created.name });
  };

  return (
    <div className="studio-root">
      <nav className="studio-rail" aria-label="Studio">
        <div className="studio-rail-top titlebar-drag" />
        <RailButton label="Chat" active={activeTab?.kind === "chat" || activeTab?.kind === "work"} onClick={() => open({ kind: "chat", title: "Chat", closable: false })}><MessageSquare size={17} /></RailButton>
        <RailButton label="Terminals" active={activeTab?.kind === "terminals"} onClick={() => open({ kind: "terminals", title: "Terminals" })}><SquareTerminal size={17} /></RailButton>
        <RailButton label="Files" active={activeTab?.kind === "files"} onClick={() => open({ kind: "files", title: "Files", slug: "files", closable: false })}><Folder size={17} /></RailButton>
        <RailButton label="Apps" active={activeTab?.kind === "apps"} onClick={() => open({ kind: "apps", title: "Apps" })}><LayoutGrid size={17} /></RailButton>
        <div className="flex-1" />
        <RailButton label="Back to Desktop view" onClick={() => setEnabled(false)}><Monitor size={17} /></RailButton>
        <RailButton label="Settings" active={activeTab?.kind === "settings"} onClick={() => open({ kind: "settings", title: "Settings" })}><Settings size={17} /></RailButton>
      </nav>

      <aside className="studio-sidebar">
        <div className="studio-sidebar-head titlebar-drag" />
        <div className="studio-search">
          <Search size={13} />
          <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter" aria-label="Filter sidebar" data-no-focus-ring />
          <button type="button" className="studio-kbd" onClick={() => useUi.getState().setPaletteOpen(true)}>⌘K</button>
        </div>
        <div className="studio-sidebar-scroll">
          <div className="studio-section">
            <SidebarRow icon={<MessageSquare size={14} />} label="New chat" onClick={() => open({ kind: "chat", title: "Chat", closable: false })} />
            <SidebarRow icon={<Plus size={14} />} label="New terminal" onClick={() => { void newTerminal(); }} />
          </div>
          <div className="studio-section">
            <div className="studio-section-title">Terminals <span>{visibleSessions.length}</span></div>
            {visibleSessions.map((session) => (
              <SidebarRow
                key={session.name}
                icon={<StatusDot status={sessionStatus(session)} />}
                label={session.subtitle || session.project || session.name}
                meta={session.branch ?? session.agent}
                active={activeTab?.kind === "terminal" && activeTab.sessionName === session.name}
                onClick={() => open({ kind: "terminal", sessionName: session.name, title: session.subtitle || session.project || session.name })}
              />
            ))}
            {visibleSessions.length === 0 ? <p className="studio-empty">No terminals yet</p> : null}
          </div>
          <div className="studio-section">
            <div className="studio-section-title">Projects <span>{visibleProjects.length}</span></div>
            {visibleProjects.map((project) => (
              <SidebarRow
                key={project.slug}
                icon={<Folder size={14} />}
                label={project.name}
                active={activeTab?.kind === "project" && activeTab.projectSlug === project.slug}
                onClick={() => open({ kind: "project", projectSlug: project.slug, title: project.name })}
              />
            ))}
          </div>
        </div>
      </aside>

      <main className="studio-main">
        <div className="studio-tabs titlebar-drag" role="tablist" aria-label="Open tabs">
          {tabs.map((tab) => (
            <div key={tab.id} className="studio-tab" data-active={tab.id === activeTabId || undefined}>
              <button type="button" role="tab" aria-selected={tab.id === activeTabId} onClick={() => useTabs.getState().focusTab(tab.id)}>
                {tabIcon(tab)}
                <span>{tab.title}</span>
              </button>
              {tab.closable ? (
                <button type="button" className="studio-tab-close" aria-label={`Close ${tab.title}`} onClick={() => useTabs.getState().closeTab(tab.id)}><X size={11} /></button>
              ) : null}
            </div>
          ))}
          <button type="button" className="studio-tab-new" aria-label="New terminal" onClick={() => { void newTerminal(); }}><Plus size={13} /></button>
        </div>
        <div className="studio-card">
          <StudioPresentationContext.Provider value={true}>
          {tabs.map((tab) => {
            const active = tab.id === activeTabId;
            return (
              <div key={tab.id} className="studio-pane" hidden={!active}>
                <TabErrorBoundary tabTitle={tab.title} onClose={() => useTabs.getState().closeTab(tab.id)}>
                  <TabPane tab={tab} active={active} visible={active} />
                </TabErrorBoundary>
              </div>
            );
          })}
          </StudioPresentationContext.Provider>
        </div>
        <footer className="studio-status">
          <span className="studio-status-item"><span className="studio-dot" style={{ background: api ? "var(--success)" : "var(--danger)" }} />{handle ?? "Matrix computer"}</span>
          {working > 0 ? <span className="studio-status-item"><StatusDot status="running" />{working} working</span> : null}
          {waiting > 0 ? <span className="studio-status-item"><StatusDot status="waiting" />{waiting} waiting for you</span> : null}
          <span className="flex-1" />
          <span className="studio-status-item">Studio preview</span>
        </footer>
      </main>
    </div>
  );
}
