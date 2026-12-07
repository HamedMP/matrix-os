// SPIKE (ENG-732, spec 2770): Studio prototype modeled on Orca's shell —
// rail, workspace sidebar, tabs in the title row, full-bleed workspace and a
// full-width status bar — mounting the real panes through TabPane.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ChevronRight, Folder, Globe2, LayoutGrid, MessageSquare, Monitor, PanelLeft, Plus, Search, Settings, SquareTerminal, X } from "@renderer/lib/hugeicons";
import { useTabs, type Tab } from "../../stores/tabs";
import { useBoard } from "../../stores/board";
import { useConnection } from "../../stores/connection";
import { useShellSessions, type ShellSessionSummary, type ShellVisualStatus } from "../../stores/shell-sessions";
import { useStudioSpike } from "../../stores/studio-spike";
import { useUi } from "../../stores/ui";
import { TabErrorBoundary, TabPane } from "../mission-control/TabContent";
import { createCanonicalChatClient } from "../../lib/canonical-chat-client";
import { useWorkRailPage } from "../work/work-rail/use-work-rail-order";
import { StudioPresentationContext, StudioTerminalControlsHost } from "./studio-context";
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

const GENERIC_NAMES = new Set(["terminal", "bash", "zsh", "sh", "shell"]);

function shortPath(cwd?: string): string {
  if (!cwd) return "";
  const parts = cwd.replace(/\/+$/, "").split("/");
  return parts.slice(-2).join("/") || cwd;
}

function sessionTitle(session: ShellSessionSummary): string {
  if (session.subtitle) return session.subtitle;
  if (!GENERIC_NAMES.has(session.name.trim().toLowerCase())) return session.name;
  const folder = session.cwd?.split("/").filter(Boolean).pop();
  return folder ? `${folder}` : session.name;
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
  const [collapsedGroups, setCollapsedGroups] = useState<string[]>([]);
  const [controlsHost, setControlsHost] = useState<HTMLDivElement | null>(null);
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

  // Keyboard: Cmd+1..9 jumps to a tab; Cmd+Shift+[ / ] moves between tabs.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.metaKey || event.altKey || event.ctrlKey) return;
      const { tabs: current, activeTabId: activeId, focusTab } = useTabs.getState();
      if (!event.shiftKey && /^[1-9]$/.test(event.key)) {
        const target = event.key === "9" ? current[current.length - 1] : current[Number(event.key) - 1];
        if (target) { event.preventDefault(); focusTab(target.id); }
        return;
      }
      if (event.shiftKey && (event.key === "[" || event.key === "]" || event.key === "{" || event.key === "}")) {
        const index = current.findIndex((tab) => tab.id === activeId);
        if (index < 0 || current.length < 2) return;
        const step = event.key === "[" || event.key === "{" ? -1 : 1;
        event.preventDefault();
        focusTab(current[(index + step + current.length) % current.length]!.id);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const open = (spec: OpenSpec) => useTabs.getState().openTab(spec);
  const activeTab = tabs.find((tab) => tab.id === activeTabId);
  const query = filter.trim().toLowerCase();
  const liveSessions = useMemo(() => sessions
    .filter((s) => s.status !== "exited" && (!query || sessionTitle(s).toLowerCase().includes(query)))
    .sort((a, b) => (Date.parse(b.updatedAt ?? "") || 0) - (Date.parse(a.updatedAt ?? "") || 0))
    .slice(0, 60), [sessions, query]);
  // Orca-style tree: terminals grouped under their project; home terminals first.
  const projectGroups = useMemo(() => {
    const byKey = new Map<string, { key: string; slug?: string; name: string; sessions: ShellSessionSummary[]; working: number; waiting: number }>();
    const home = { key: "home", name: "Home", sessions: [] as ShellSessionSummary[], working: 0, waiting: 0 };
    byKey.set("home", home);
    for (const project of projects) {
      byKey.set(project.id ?? project.slug, { key: project.id ?? project.slug, slug: project.slug, name: project.name, sessions: [], working: 0, waiting: 0 });
      if (project.id && project.id !== project.slug) byKey.set(project.slug, byKey.get(project.id)!);
    }
    for (const session of liveSessions) {
      const group = (session.projectId && byKey.get(session.projectId)) || home;
      group.sessions.push(session);
      const status = sessionStatus(session);
      if (status === "running") group.working += 1;
      if (status === "waiting") group.waiting += 1;
    }
    const groups = [...new Set(byKey.values())];
    return groups
      .filter((g) => g.key === "home" ? g.sessions.length > 0 : (!query || g.name.toLowerCase().includes(query) || g.sessions.length > 0))
      .sort((a, b) => (a.key === "home" ? -1 : b.key === "home" ? 1 : 0) || (b.sessions.length > 0 ? 1 : 0) - (a.sessions.length > 0 ? 1 : 0))
      .slice(0, 80);
  }, [projects, liveSessions, query]);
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
                <span>Projects</span>
                <button type="button" className="studio-icon-button" aria-label="New terminal" onClick={() => { void newTerminal(); }}><Plus size={14} /></button>
              </header>
              {projectGroups.map((group) => {
                const collapsed = collapsedGroups.includes(group.key);
                const projectActive = activeTab?.kind === "project" && group.slug !== undefined && activeTab.projectSlug === group.slug;
                return (
                  <div key={group.key} className="studio-group">
                    <div className="studio-row studio-group-row" data-active={projectActive || undefined}>
                      <button type="button" className="studio-group-toggle" aria-label={collapsed ? `Expand ${group.name}` : `Collapse ${group.name}`} aria-expanded={!collapsed}
                        onClick={() => setCollapsedGroups((keys) => keys.includes(group.key) ? keys.filter((k) => k !== group.key) : [...keys, group.key])}>
                        <ChevronRight size={12} className="studio-chevron" data-open={!collapsed || undefined} />
                      </button>
                      <button type="button" className="studio-group-main"
                        onClick={() => group.slug ? open({ kind: "project", projectSlug: group.slug, title: group.name }) : undefined}>
                        <span className="studio-project-badge">{group.name.slice(0, 1).toUpperCase()}</span>
                        <span className="studio-row-label">{group.name}</span>
                        {group.working > 0 ? <StatusMark status="running" /> : group.waiting > 0 ? <StatusMark status="waiting" /> : null}
                        <span className="studio-group-count">{group.sessions.length || ""}</span>
                      </button>
                    </div>
                    {collapsed ? null : group.sessions.map((session) => {
                      const status = sessionStatus(session);
                      const active = activeTab?.kind === "terminal" && activeTab.sessionName === session.name;
                      const meta = [session.branch, session.agent, session.model].filter(Boolean).join(" · ") || shortPath(session.cwd);
                      return (
                        <button key={session.name} type="button" className="studio-card-row studio-card-nested" data-active={active || undefined}
                          onClick={() => open({ kind: "terminal", sessionName: session.name, title: sessionTitle(session) })}>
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
                  </div>
                );
              })}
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
          <div className="flex-1" />
          <div ref={setControlsHost} className="studio-tab-tools" />
        </div>
        <div className="studio-workspace">
          <StudioPresentationContext.Provider value={true}>
            {tabs.map((tab) => {
              const active = tab.id === activeTabId;
              return (
                <div key={tab.id} className="studio-pane" hidden={!active}>
                  <StudioTerminalControlsHost.Provider value={active ? controlsHost : null}>
                    <TabErrorBoundary tabTitle={tab.title} onClose={() => useTabs.getState().closeTab(tab.id)}>
                      <TabPane tab={tab} active={active} visible={active} />
                    </TabErrorBoundary>
                  </StudioTerminalControlsHost.Provider>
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
