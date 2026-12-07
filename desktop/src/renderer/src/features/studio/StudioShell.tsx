// SPIKE (ENG-732, spec 2770): Studio prototype modeled on Orca's shell —
// rail, workspace sidebar, tabs in the title row, full-bleed workspace and a
// full-width status bar — mounting the real panes through TabPane.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Folder, Globe2, LayoutGrid, MessageSquare, Monitor, PanelLeft, Plus, Search, Settings, SquareTerminal, X } from "@renderer/lib/hugeicons";
import { useTabs, type Tab } from "../../stores/tabs";
import { useBoard } from "../../stores/board";
import { useConnection } from "../../stores/connection";
import { useShellSessions, type ShellSessionSummary, type ShellVisualStatus } from "../../stores/shell-sessions";
import { useStudioSpike } from "../../stores/studio-spike";
import { useUi } from "../../stores/ui";
import { TabErrorBoundary, TabPane } from "../mission-control/TabContent";
import { createCanonicalChatClient } from "../../lib/canonical-chat-client";
import { useWorkRailPage } from "../work/work-rail/use-work-rail-order";
import { StudioPresentationContext } from "./studio-context";
import "./studio.css";

type OpenSpec = Parameters<ReturnType<typeof useTabs.getState>["openTab"]>[0];

const STATUS_LABEL: Record<ShellVisualStatus, string> = { running: "Working", waiting: "Needs you", finished: "Done", idle: "Idle" };

function sessionStatus(session: ShellSessionSummary): ShellVisualStatus {
  return session.agentVisualStatus ?? session.visualStatus ?? "idle";
}

function ago(iso?: string): string {
  if (!iso) return "";
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return "";
  const m = Math.floor(ms / 60_000);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

function StatusMark({ status }: { status: ShellVisualStatus }) {
  return <span className="studio-status-mark" data-status={status} aria-label={STATUS_LABEL[status]} title={STATUS_LABEL[status]} />;
}

function RailButton({ label, active, onClick, children }: { label: string; active?: boolean; onClick: () => void; children: ReactNode }) {
  return <button type="button" className="studio-rail-button" data-active={active || undefined} aria-label={label} title={label} onClick={onClick}>{children}</button>;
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

function sessionTitle(session: ShellSessionSummary): string {
  return session.subtitle || session.project || session.name;
}

export default function StudioShell() {
  const tabs = useTabs((s) => s.tabs);
  const activeTabId = useTabs((s) => s.activeTabId);
  const projects = useBoard((s) => s.projects);
  const sessions = useShellSessions((s) => s.sessions);
  const api = useConnection((s) => s.api);
  const handle = useConnection((s) => s.handle);
  const [filter, setFilter] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const runtimeSlot = useConnection((s) => s.runtimeSlot);
  const chatClient = useMemo(() => api ? createCanonicalChatClient(api) : null, [api]);
  const [chatVersion, setChatVersion] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setChatVersion((v) => v + 1), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const needsYou = useWorkRailPage(chatClient, { group: "needsYou" }, `studio:${runtimeSlot}`, chatVersion, 8);
  const workingChats = useWorkRailPage(chatClient, { group: "working" }, `studio:${runtimeSlot}`, chatVersion, 8);
  const recentChats = useWorkRailPage(chatClient, { group: "done" }, `studio:${runtimeSlot}`, chatVersion, 12);

  useEffect(() => {
    if (!api) return;
    void useShellSessions.getState().load(api);
    const timer = window.setInterval(() => { void useShellSessions.getState().load(api); }, 20_000);
    return () => window.clearInterval(timer);
  }, [api]);

  useEffect(() => {
    if (tabs.length === 0) useTabs.getState().openTab({ kind: "chat", title: "Chat", closable: false });
  }, [tabs.length]);

  const open = (spec: OpenSpec) => useTabs.getState().openTab(spec);
  const activeTab = tabs.find((tab) => tab.id === activeTabId);
  const query = filter.trim().toLowerCase();
  const liveSessions = useMemo(() => sessions
    .filter((s) => s.status !== "exited" && (!query || sessionTitle(s).toLowerCase().includes(query)))
    .sort((a, b) => (Date.parse(b.updatedAt ?? "") || 0) - (Date.parse(a.updatedAt ?? "") || 0))
    .slice(0, 60), [sessions, query]);
  const visibleProjects = useMemo(() => projects.filter((p) => !query || p.name.toLowerCase().includes(query)).slice(0, 60), [projects, query]);
  const working = sessions.filter((s) => sessionStatus(s) === "running").length;
  const waiting = sessions.filter((s) => sessionStatus(s) === "waiting").length;

  const newTerminal = async () => {
    if (!api) return;
    const created = await useShellSessions.getState().create(api);
    if (created) open({ kind: "terminal", sessionName: created.name, title: sessionTitle(created) });
  };

  return (
    <div className="studio-root" data-sidebar={sidebarOpen ? "open" : "closed"}>
      <nav className="studio-rail" aria-label="Studio">
        <div className="studio-titlebar-gap titlebar-drag" />
        <RailButton label="Chat" active={activeTab?.kind === "chat" || activeTab?.kind === "work"} onClick={() => open({ kind: "chat", title: "Chat", closable: false })}><MessageSquare size={16} /></RailButton>
        <RailButton label="Terminals" active={activeTab?.kind === "terminals"} onClick={() => open({ kind: "terminals", title: "Terminals" })}><SquareTerminal size={16} /></RailButton>
        <RailButton label="Files" active={activeTab?.kind === "files"} onClick={() => open({ kind: "files", title: "Files", slug: "files", closable: false })}><Folder size={16} /></RailButton>
        <RailButton label="Apps" active={activeTab?.kind === "apps"} onClick={() => open({ kind: "apps", title: "Apps" })}><LayoutGrid size={16} /></RailButton>
        <div className="flex-1" />
        <RailButton label="Desktop view" onClick={() => useStudioSpike.getState().setEnabled(false)}><Monitor size={16} /></RailButton>
        <RailButton label="Settings" active={activeTab?.kind === "settings"} onClick={() => open({ kind: "settings", title: "Settings" })}><Settings size={16} /></RailButton>
      </nav>

      {sidebarOpen ? (
        <aside className="studio-sidebar">
          <div className="studio-sidebar-head titlebar-drag">
            <span className="studio-app-name">Matrix</span>
            <button type="button" className="studio-icon-button" aria-label="Hide sidebar" onClick={() => setSidebarOpen(false)}><PanelLeft size={15} /></button>
          </div>
          <label className="studio-search">
            <Search size={14} />
            <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Search" aria-label="Search sidebar" data-no-focus-ring />
            <button type="button" className="studio-kbd" onClick={() => useUi.getState().setPaletteOpen(true)}>⌘K</button>
          </label>
          <div className="studio-sidebar-scroll">
            <section className="studio-section">
              <header className="studio-section-head">
                <span>Chats</span>
                <button type="button" className="studio-icon-button" aria-label="New chat" onClick={() => open({ kind: "chat", title: "Chat", closable: false })}><Plus size={14} /></button>
              </header>
              {[...needsYou.rows.map((row) => ({ row, status: "waiting" as const })), ...workingChats.rows.map((row) => ({ row, status: "running" as const })), ...recentChats.rows.map((row) => ({ row, status: "idle" as const }))]
                .filter(({ row }) => !query || (row.chat.title ?? "").toLowerCase().includes(query))
                .map(({ row, status }) => {
                  const title = row.chat.title || "Untitled chat";
                  const active = (activeTab?.kind === "chat" || activeTab?.kind === "work") && activeTab.chatId === row.chat.id;
                  return (
                    <button key={row.chat.id} type="button" className="studio-row" data-active={active || undefined}
                      onClick={() => open({ kind: "chat", title, chatId: row.chat.id, chatTitle: title, closable: false })}>
                      <span className="studio-row-icon">{status === "idle" ? <MessageSquare size={13} /> : <StatusMark status={status} />}</span>
                      <span className="studio-row-label">{title}</span>
                      <span className="studio-card-time">{ago(row.chat.activityAt ?? row.chat.updatedAt)}</span>
                    </button>
                  );
                })}
            </section>
            <section className="studio-section">
              <header className="studio-section-head">
                <span>Terminals</span>
                <button type="button" className="studio-icon-button" aria-label="New terminal" onClick={() => { void newTerminal(); }}><Plus size={14} /></button>
              </header>
              {liveSessions.map((session) => {
                const status = sessionStatus(session);
                const active = activeTab?.kind === "terminal" && activeTab.sessionName === session.name;
                const meta = [session.branch, session.agent, session.model].filter(Boolean).join(" · ") || session.cwd;
                return (
                  <button
                    key={session.name}
                    type="button"
                    className="studio-card-row"
                    data-active={active || undefined}
                    onClick={() => open({ kind: "terminal", sessionName: session.name, title: sessionTitle(session) })}
                  >
                    <span className="studio-card-line">
                      <span className="studio-card-title">{sessionTitle(session)}</span>
                      <span className="studio-card-time">{ago(session.agentUpdatedAt ?? session.updatedAt)}</span>
                    </span>
                    <span className="studio-card-line studio-card-meta">
                      <StatusMark status={status} />
                      <span className="studio-card-meta-text">{status === "idle" ? meta : `${STATUS_LABEL[status]} · ${meta}`}</span>
                    </span>
                  </button>
                );
              })}
              {liveSessions.length === 0 ? <p className="studio-empty">No terminals</p> : null}
            </section>
            <section className="studio-section">
              <header className="studio-section-head"><span>Projects</span></header>
              {visibleProjects.map((project) => (
                <button
                  key={project.slug}
                  type="button"
                  className="studio-row"
                  data-active={(activeTab?.kind === "project" && activeTab.projectSlug === project.slug) || undefined}
                  onClick={() => open({ kind: "project", projectSlug: project.slug, title: project.name })}
                >
                  <span className="studio-project-badge">{project.name.slice(0, 1).toUpperCase()}</span>
                  <span className="studio-row-label">{project.name}</span>
                </button>
              ))}
            </section>
          </div>
        </aside>
      ) : null}

      <main className="studio-main">
        <div className="studio-tabs titlebar-drag" role="tablist" aria-label="Open tabs">
          {!sidebarOpen ? (
            <button type="button" className="studio-icon-button studio-sidebar-reveal" aria-label="Show sidebar" onClick={() => setSidebarOpen(true)}><PanelLeft size={15} /></button>
          ) : null}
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
          <button type="button" className="studio-icon-button" aria-label="New terminal tab" onClick={() => { void newTerminal(); }}><Plus size={14} /></button>
        </div>
        <div className="studio-workspace">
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
      </main>

      <footer className="studio-statusbar">
        <span className="studio-status-item"><span className="studio-online" data-online={api ? "true" : "false"} />{handle ?? "Matrix computer"}</span>
        <span className="studio-status-item">{sessions.length} terminals</span>
        {working > 0 ? <span className="studio-status-item"><StatusMark status="running" />{working} working</span> : null}
        {waiting > 0 ? <span className="studio-status-item"><StatusMark status="waiting" />{waiting} need you</span> : null}
        <span className="flex-1" />
        <button type="button" className="studio-status-item" onClick={() => useUi.getState().setPaletteOpen(true)}>⌘K Commands</button>
      </footer>
    </div>
  );
}
