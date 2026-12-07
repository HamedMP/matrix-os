// Studio workspace sidebar: search, Chats, Projects with terminal cards.
// Section header, search field and two-line workspace card recipes are ported
// from Orca (MIT, Copyright (c) 2026 Lovecast Inc.): SidebarNav.tsx,
// SidebarSectionHeader.tsx, worktree-card-surface.tsx. See THIRD_PARTY_NOTICES.md.
import { useEffect, useMemo, useState } from "react";
import { ChevronRight, MessageSquare, Plus, Search, SquareArrowOutUpRight } from "lucide-react";
import { useTabs, type Tab } from "../../stores/tabs";
import { useBoard } from "../../stores/board";
import { useConnection } from "../../stores/connection";
import { useShellSessions } from "../../stores/shell-sessions";
import { useUi } from "../../stores/ui";
import { createCanonicalChatClient } from "../../lib/canonical-chat-client";
import { useWorkRailPage } from "../work/work-rail/use-work-rail-order";
import { ICON_STROKE, ago, groupSessionsByProject, projectBadgeHue, sessionStatus, sessionTitle, shortPath, STATUS_LABEL, toggleKey } from "./studio-model";
import { KeyCaps, ProjectBadge, StatusGlyph } from "./studio-parts";

function SectionHeader({ title, actions }: { title: string; actions?: React.ReactNode }) {
  return (
    <div className="studio-section-head">
      <span className="studio-section-title">{title}</span>
      {actions ? <div className="studio-section-actions">{actions}</div> : null}
    </div>
  );
}

function useStudioChats() {
  const api = useConnection((s) => s.api);
  const runtimeSlot = useConnection((s) => s.runtimeSlot);
  const chatClient = useMemo(() => api ? createCanonicalChatClient(api) : null, [api]);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setVersion((v) => v + 1), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const scope = `studio:${runtimeSlot}`;
  const needsYou = useWorkRailPage(chatClient, { group: "needsYou" }, scope, version, 8);
  const working = useWorkRailPage(chatClient, { group: "working" }, scope, version, 8);
  const recent = useWorkRailPage(chatClient, { group: "done" }, scope, version, 12);
  return [
    ...needsYou.rows.map((row) => ({ row, status: "waiting" as const })),
    ...working.rows.map((row) => ({ row, status: "running" as const })),
    ...recent.rows.map((row) => ({ row, status: "idle" as const })),
  ];
}

export function StudioSidebar({ activeTab, onNewTerminal }: { activeTab: Tab | undefined; onNewTerminal: () => void }) {
  const projects = useBoard((s) => s.projects);
  const sessions = useShellSessions((s) => s.sessions);
  const chats = useStudioChats();
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const open = useTabs((s) => s.openTab);
  const groups = useMemo(() => groupSessionsByProject(projects, sessions), [projects, sessions]);
  const collapsedSet = useMemo(() => new Set(collapsed), [collapsed]);
  const chatActive = activeTab?.kind === "chat" || activeTab?.kind === "work";

  return (
    <aside className="studio-sidebar" aria-label="Workspaces">
      <div className="studio-sidebar-scroll">
        <div className="studio-sidebar-nav">
          <button type="button" className="studio-search" aria-label="Search chats, terminals and commands" onClick={() => useUi.getState().setPaletteOpen(true)}>
            <Search size={16} strokeWidth={ICON_STROKE} className="studio-search-icon" />
            <span className="studio-search-label">Search</span>
            <KeyCaps keys={["⌘", "K"]} />
          </button>
        </div>

        <section className="studio-section studio-section-split">
          <SectionHeader title="Chats" actions={
            <button type="button" className="studio-section-action" aria-label="New chat" title="New chat" onClick={() => open({ kind: "chat", title: "Chat", closable: false })}>
              <Plus size={14} strokeWidth={ICON_STROKE} />
            </button>
          } />
          <div className="studio-card-list">
            {chats.map(({ row, status }) => {
              const title = row.chat.title || "Untitled chat";
              const active = chatActive && activeTab?.chatId === row.chat.id;
              return (
                <button key={row.chat.id} type="button" className="studio-card" data-single-line="" data-active={active || undefined}
                  onClick={() => open({ kind: "chat", title, chatId: row.chat.id, chatTitle: title, closable: false })}>
                  <span className="studio-card-line">
                    <span className="studio-card-lead">{status === "idle" ? <MessageSquare size={12} strokeWidth={ICON_STROKE} /> : <StatusGlyph status={status} />}</span>
                    <span className="studio-card-title">{title}</span>
                    <span className="studio-card-time">{ago(row.chat.activityAt ?? row.chat.updatedAt)}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        <section className="studio-section">
          <SectionHeader title="Projects" actions={
            <button type="button" className="studio-section-action" aria-label="New terminal" title="New terminal" onClick={onNewTerminal}>
              <Plus size={14} strokeWidth={ICON_STROKE} />
            </button>
          } />
          <div className="studio-project-list">
            {groups.map((group) => {
              const isCollapsed = collapsedSet.has(group.key);
              return (
                <div key={group.key} className="studio-project">
                  <div className="studio-project-row">
                    <button type="button" className="studio-project-toggle" aria-expanded={!isCollapsed}
                      aria-label={isCollapsed ? `Expand ${group.name}` : `Collapse ${group.name}`}
                      onClick={() => setCollapsed((keys) => toggleKey(keys, group.key))} />
                    <ProjectBadge name={group.name} hue={projectBadgeHue(group.name)} />
                    <span className="studio-project-name">{group.name}</span>
                    <ChevronRight size={12} strokeWidth={2} className="studio-project-chevron" data-open={!isCollapsed || undefined} aria-hidden />
                    {group.working > 0 ? <StatusGlyph status="running" /> : group.waiting > 0 ? <StatusGlyph status="waiting" /> : null}
                    {group.slug ? (
                      <button type="button" className="studio-project-action" aria-label={`Open ${group.name}`} title="Open project"
                        onClick={() => open({ kind: "project", projectSlug: group.slug, title: group.name })}>
                        <SquareArrowOutUpRight size={12} strokeWidth={ICON_STROKE} />
                      </button>
                    ) : null}
                  </div>
                  {isCollapsed ? null : group.sessions.map((session) => {
                    const status = sessionStatus(session);
                    const active = activeTab?.kind === "terminal" && activeTab.sessionName === session.name;
                    const meta = [session.branch, session.agent, session.model].filter(Boolean).join(" · ") || shortPath(session.cwd);
                    const metaText = status === "idle" ? meta : [STATUS_LABEL[status], meta].filter(Boolean).join(" · ");
                    return (
                      <button key={session.name} type="button" className="studio-card" data-active={active || undefined} data-single-line={metaText ? undefined : ""}
                        onClick={() => open({ kind: "terminal", sessionName: session.name, title: sessionTitle(session) })}>
                        <span className="studio-card-line">
                          <span className="studio-card-title">{sessionTitle(session)}</span>
                          <span className="studio-card-time">{ago(session.agentUpdatedAt ?? session.updatedAt)}</span>
                        </span>
                        {metaText ? (
                          <span className="studio-card-line studio-card-meta">
                            <StatusGlyph status={status} />
                            <span className="studio-card-meta-text">{metaText}</span>
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </aside>
  );
}
