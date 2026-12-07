"use client";

import { ChatRailOrderContext, ChatRailOrderItem, ChatRailSection, OverflowingChatTitle, ProjectActionsButton, ProjectActionsMenu, filterChatsByImportSource,
  projectManagementMenuItems, projectShareMenuItem, useMinuteClock, type ChatImportSourceFilterValue, type ProjectMenuAction } from "@matrix-os/ui";
import { Archive, ChevronRight, Folder, FolderOpen, Plus } from "lucide-react";
import { useContext, useState, type ReactNode } from "react";
import { ShellFileAuthority } from "@/components/file-browser/ShellFileAuthority";
import { Button } from "@/components/ui/button";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import type { RenameableConversation } from "./ChatTitleRename";
import { usePagedProjectChats, type FetchedProjectChat } from "./usePagedProjectChats";
import { projectChats, type WebProject, type WebProjectsState } from "./web-projects";
import { orderWebChatRows } from "./useWebChatRailOrder";
import { WebProjectArchiveDialog, type ArchiveProjectChats } from "./WebProjectArchive";
import { WebProjectEditDialog } from "./WebProjectDialogs";
import { useWebProjectActions } from "./useWebProjectActions";
import { useWebProjectManagement, type WebProjectManagement } from "./useWebProjectManagement";
import type { CanonicalChatNavigationPageQuery, CanonicalChatNavigationPageResponse } from "@matrix-os/contracts";

// Same page size as the Electron Desktop project list.
const PROJECT_CHAT_PAGE = 5;
export type ProjectRow = { kind: "known"; chat: RenameableConversation } | { kind: "fetched"; chat: FetchedProjectChat };
export type ProjectTitleOverrides = Readonly<Record<string, { title: string; titleVersion: number }>>;
export function withRenamedProjectTitles(chats: readonly FetchedProjectChat[], titles: ProjectTitleOverrides): FetchedProjectChat[] {
  return chats.map(chat => {
    const saved = titles[chat.id];
    if (!saved || chat.titleVersion >= saved.titleVersion) return chat;
    return { ...chat, title: saved.title, titleVersion: saved.titleVersion,
      ...(chat.canonicalRecord ? { canonicalRecord: { ...chat.canonicalRecord,
        chat: { ...chat.canonicalRecord.chat, title: saved.title, titleVersion: saved.titleVersion } } } : {}) };
  });
}

type WebProjectsNavProps = {
  state: WebProjectsState;
  gatewayUrl: string;
  chats: readonly RenameableConversation[];
  /** Chats already in navigation, or deleted here; their paged copies are never shown as extra rows. */
  listedChatIds: ReadonlySet<string>;
  activeChatId?: string;
  activeChatTitle?: string;
  renamedTitles?: ProjectTitleOverrides;
  onSelectChat(chatId: string): void;
  /** Narrows the sidebar to one project, as on Electron Desktop. */
  onFocusProject(project: WebProject): void;
  /** The project of the open Chat or draft. */
  activeChatProjectId?: string;
  /** Leaves the open Chat or draft after the gateway confirmed deletion of its project, whose Chats it deleted. */
  onLeaveDeletedProject?(): void;
  renderChat(chat: RenameableConversation, nowMs: number): ReactNode;
  /** "pinned" renders only pinned project rows, for the Pinned section; the default renders the Projects section. */
  placement?: "projects" | "pinned";
  mobile?: boolean;
  unreadOnly?: boolean;
  sourceFilter?: ChatImportSourceFilterValue;
  searchQuery?: string;
  onArchiveProject?: ArchiveProjectChats;
  loadNavigationPage?: (input: CanonicalChatNavigationPageQuery) => Promise<CanonicalChatNavigationPageResponse>;
  refreshVersion?: number | string;
  chatReadStateUpdates?: readonly import("@matrix-os/ui").ChatNavigationRecord[];
};

export function WebProjectsNav(props: WebProjectsNavProps) {
  return <ShellFileAuthority>{authority => <WebProjectsNavForAuthority {...props} filesAuthority={authority} />}</ShellFileAuthority>;
}

function WebProjectsNavForAuthority({ state, gatewayUrl, chats, listedChatIds, activeChatId, activeChatTitle, renamedTitles = {}, onSelectChat, onFocusProject,
  activeChatProjectId, onLeaveDeletedProject, renderChat, placement = "projects", mobile = false, unreadOnly = false, sourceFilter = "all", searchQuery = "",
  onArchiveProject, loadNavigationPage, refreshVersion = 0, chatReadStateUpdates, filesAuthority }: WebProjectsNavProps & { filesAuthority: string }) {
  const { projects, loading, error, retry } = state;
  const [groupExpanded, setGroupExpanded] = useState(true);
  // Web Mobile follows Native Mobile, which does not manage or pin projects yet.
  const manage = !mobile;
  const management = useWebProjectManagement({
    state, gatewayUrl, enabled: manage,
    onProjectAdded: project => { retry(); onFocusProject(project); },
    onProjectDeleted: project => {
      retry();
      const activeInProject = activeChatProjectId === project.id || activeChatProjectId === project.slug
        || projectChats(chats, project).some(chat => chat.id === activeChatId);
      if (activeInProject) onLeaveDeletedProject?.();
    },
  });
  // As on Electron Desktop, pinned projects move from Projects to the Pinned section.
  const shown = !manage ? (placement === "pinned" ? [] : projects)
    : projects.filter(project => Boolean(project.pinned) === (placement === "pinned"));
  const groups = shown.map(project => <WebProjectGroup key={`${state.identity}/${project.id}/${unreadOnly}/${sourceFilter}`} project={project} gatewayUrl={gatewayUrl}
    chats={projectChats(chats, project)} listedChatIds={listedChatIds}
    activeChatId={activeChatId} activeChatTitle={activeChatTitle} renamedTitles={renamedTitles} onSelectChat={onSelectChat} onFocusProject={onFocusProject}
    renderChat={renderChat} mobile={mobile} unreadOnly={unreadOnly} sourceFilter={sourceFilter} searchQuery={searchQuery} onArchiveProject={onArchiveProject}
    loadNavigationPage={loadNavigationPage} refreshVersion={refreshVersion} chatReadStateUpdates={chatReadStateUpdates}
    management={manage ? management : null} filesAuthority={filesAuthority} onChanged={retry} />);
  if (placement === "pinned") return <>{groups}{management.dialogs}</>;
  const openAdd = () => { setGroupExpanded(true); management.openAdd(); };
  // Same rail geometry as Electron Desktop: no inset of its own, so the heading lines up with the lifecycle sections.
  return <nav aria-label="Projects">
    <ChatRailSection label="Projects" count={shown.length} countLabel={`${shown.length} hidden ${shown.length === 1 ? "project" : "projects"}`}
      expanded={groupExpanded} onExpandedChange={setGroupExpanded}
      action={manage ? <button type="button" aria-label="Create project" title="New project" className="matrix-chat-rail-section-action" onClick={openAdd}>
        <Plus aria-hidden="true" size={15} strokeWidth={1.5} />
      </button> : undefined}>
      {loading ? <p role="status" className="matrix-web-project-note">Loading projects…</p> : null}
      {error ? <div className="matrix-web-project-note">
        <p role="alert">Projects could not be loaded.</p>
        <Button variant="ghost" size="sm" type="button" className="matrix-web-project-more" data-mobile={mobile || undefined} onClick={retry}>Retry projects</Button>
      </div> : null}
      {!loading && !error && projects.length === 0 ? <div className="matrix-web-project-note">
        <p className="matrix-web-project-note-title">No projects on this computer yet.</p>
        <p>{manage ? "Create a project to get started." : "Create a project in Matrix Desktop to get started."}</p>
        {manage ? <Button variant="ghost" size="sm" type="button" className="matrix-web-project-more" onClick={openAdd}>Create your first project</Button> : null}
      </div> : null}
      {groups}
    </ChatRailSection>
    {management.dialogs}
  </nav>;
}

/** The project row menu with Electron Desktop's actions, order, and states; Web Mobile keeps only archiving. */
function useWebProjectRowMenu({ project, gatewayUrl, filesAuthority, onChanged, management, onArchiveProject }: {
  project: WebProject; gatewayUrl: string; filesAuthority: string; onChanged(): void;
  management: WebProjectManagement | null; onArchiveProject?: ArchiveProjectChats;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const projectActions = useWebProjectActions({ project, gatewayUrl, filesAuthority, onChanged });
  // Dialogs open after the menu closes so they receive focus.
  const afterMenu = (open: () => void) => () => { window.setTimeout(open, 0); };
  const menuOpenChange = (open: boolean) => { setMenuOpen(open); if (open) management?.prepareSharing(); };
  const archive: ProjectMenuAction[] = onArchiveProject ? [{ label: "Archive chats", ariaLabel: `Archive chats in ${project.name}`,
    icon: <Archive size={16} aria-hidden />, disabled: projectActions.pending, onSelect: () => setArchiving(true) }] : [];
  const actions: ProjectMenuAction[] = management ? projectManagementMenuItems({
    pinned: Boolean(project.pinned), available: true, filesAvailable: projectActions.filesAvailable, pending: projectActions.pending,
    onTogglePin: () => { void projectActions.update({ pinned: !project.pinned }); },
    onEdit: afterMenu(() => projectActions.setDialog("edit")),
    onShowInFiles: () => { void projectActions.showInFiles(); },
    archive,
    share: projectShareMenuItem(management.sharing, afterMenu(() => management.openShare(project))),
    onDelete: afterMenu(() => management.openDelete(project)),
  }) : archive;
  const status = <>
    {projectActions.error && projectActions.dialog !== "edit" ? <p role="alert" className="matrix-web-project-note">{projectActions.error}</p> : null}
    {projectActions.dialog === "edit" ? <WebProjectEditDialog project={project} pending={projectActions.pending} error={projectActions.error}
      onClose={() => projectActions.setDialog(null)} onSave={projectActions.update} /> : null}
    {archiving && onArchiveProject ? <WebProjectArchiveDialog projectId={project.id} projectSlug={project.slug} projectName={project.name}
      onArchive={onArchiveProject} onClose={() => setArchiving(false)} /> : null}
  </>;
  return { actions, menuOpen, menuOpenChange, status };
}

function WebProjectGroup({ project, gatewayUrl, chats, listedChatIds, activeChatId, activeChatTitle, renamedTitles, onSelectChat, onFocusProject, renderChat,
  mobile, unreadOnly, sourceFilter, searchQuery, onArchiveProject, loadNavigationPage, refreshVersion, chatReadStateUpdates, management, filesAuthority, onChanged }: {
  project: WebProject;
  gatewayUrl: string;
  chats: readonly RenameableConversation[];
  listedChatIds: ReadonlySet<string>;
  activeChatId?: string;
  activeChatTitle?: string;
  renamedTitles: ProjectTitleOverrides;
  onSelectChat(chatId: string): void;
  onFocusProject(project: WebProject): void;
  renderChat(chat: RenameableConversation, nowMs: number): ReactNode;
  mobile: boolean;
  unreadOnly: boolean;
  sourceFilter: ChatImportSourceFilterValue;
  searchQuery: string;
  onArchiveProject?: ArchiveProjectChats;
  loadNavigationPage?: (input: CanonicalChatNavigationPageQuery) => Promise<CanonicalChatNavigationPageResponse>;
  refreshVersion: number | string;
  chatReadStateUpdates?: readonly import("@matrix-os/ui").ChatNavigationRecord[];
  management: WebProjectManagement | null;
  filesAuthority: string;
  onChanged(): void;
}) {
  const { actions, menuOpen, menuOpenChange, status } = useWebProjectRowMenu({ project, gatewayUrl, filesAuthority, onChanged, management, onArchiveProject });
  const { expanded, toggleExpanded, fetched, loading, error, retry, loadMore, hasMore, capped } = usePagedProjectChats(project, gatewayUrl, unreadOnly, false, loadNavigationPage, refreshVersion, chats.map(chat => chat.id).sort().join("\0"), chatReadStateUpdates);
  const [limit, setLimit] = useState(PROJECT_CHAT_PAGE);
  const nowMs = useMinuteClock(expanded);
  const search = searchQuery.trim().toLowerCase();
  // Paged rows only fill in older Chats; a listed (or pinned, filtered, deleted) Chat keeps its normal placement.
  const unknownChats = filterChatsByImportSource(withRenamedProjectTitles(fetched, renamedTitles).filter(chat => !listedChatIds.has(chat.id)
    && (!search || chat.title.toLowerCase().includes(search))), sourceFilter, chat => chat.importSource);
  const order = useContext(ChatRailOrderContext);
  const unorderedRows: ProjectRow[] = loadNavigationPage
    ? filterChatsByImportSource(withRenamedProjectTitles(fetched, renamedTitles), sourceFilter, chat => chat.importSource)
      .filter(chat => (!listedChatIds.has(chat.id) || chats.some(item => item.id === chat.id)) && (!search || chat.title.toLowerCase().includes(search)))
      .map(chat => { const known = chats.find(item => item.id === chat.id); return known ? {kind: "known" as const, chat: known} : {kind: "fetched" as const, chat}; })
    : [...chats.map(chat => ({ kind: "known", chat } as const)), ...unknownChats.map(chat => ({ kind: "fetched", chat } as const))];
  const allRows = orderWebChatRows(unorderedRows, order.chatIds, row=>row.chat.id);
  // Never hide the open Chat behind Show more.
  const shownCount = Math.max(limit, allRows.findIndex(row => row.chat.id === activeChatId) + 1);
  const hiddenCount = allRows.length - shownCount;
  const row = <div className="matrix-web-project" data-mobile={mobile || undefined} data-menu-open={menuOpen || undefined}>
      <button type="button" aria-label={project.name} title={project.name} className="matrix-web-project-select"
        onClick={() => onFocusProject(project)}>
        {expanded ? <FolderOpen aria-hidden="true" size={15} strokeWidth={1.5} /> : <Folder aria-hidden="true" size={15} strokeWidth={1.5} />}
        <OverflowingChatTitle title={project.name} />
      </button>
      <button type="button" aria-label={`${expanded ? "Collapse" : "Expand"} ${project.name} chats`} aria-expanded={expanded}
        className="matrix-web-project-disclosure" onClick={toggleExpanded}>
        <ChevronRight aria-hidden="true" size={12} className={`transition-transform duration-200 motion-reduce:transition-none ${expanded ? "rotate-90" : ""}`} />
      </button>
      {actions.length > 0 ? <ProjectActionsButton name={project.name} items={actions} zIndex={SHELL_Z_INDEX.popover}
        className="matrix-web-project-actions" onOpenChange={menuOpenChange} /> : null}
    </div>;
  return <div>
    {actions.length > 0 ? <ProjectActionsMenu items={actions} zIndex={SHELL_Z_INDEX.popover} onOpenChange={menuOpenChange}>{row}</ProjectActionsMenu> : row}
    {status}
    {expanded ? <div className="matrix-web-project-chats">
      <ProjectChatRows rows={allRows.slice(0, shownCount)} projectId={project.id} nowMs={nowMs}
        activeChatId={activeChatId} activeChatTitle={activeChatTitle} onSelectChat={onSelectChat}
        renderChat={renderChat} mobile={mobile} />
      <ProjectChatStatus rowCount={allRows.length} loading={loading} error={error} hasMore={hasMore}
        mobile={mobile} retry={retry} filtered={unreadOnly || sourceFilter !== "all" || Boolean(search)} />
      <ProjectChatPaging projectName={project.name} hiddenCount={hiddenCount} loading={loading} error={error}
        hasMore={hasMore} capped={capped} mobile={mobile} showMore={() => setLimit(shownCount + 20)} loadMore={loadMore} />
    </div> : null}
  </div>;
}

export function ProjectChatRows({ rows, projectId, nowMs, activeChatId, activeChatTitle, onSelectChat, renderChat, mobile }: {
  rows: readonly ProjectRow[]; projectId: string; nowMs: number; activeChatId?: string; activeChatTitle?: string;
  onSelectChat(chatId: string): void; renderChat(chat: RenameableConversation, nowMs: number): ReactNode; mobile: boolean;
}) {
  const fullConversation = (chat: FetchedProjectChat): RenameableConversation | null => chat.canonicalRecord ? {
    id: chat.id, title: chat.title, preview: chat.title, messageCount: chat.canonicalRecord.chat.messageCount,
    updatedAt: Date.parse(chat.canonicalRecord.chat.activityAt ?? chat.canonicalRecord.chat.updatedAt),
    canonicalRecord: chat.canonicalRecord, readState: chat.canonicalRecord.readState,
  } : null;
  return <>{rows.map(row => row.kind === "known"
    ? <ChatRailOrderItem key={row.chat.id} id={row.chat.id} kind="chat" group={`project:${projectId}`}>
        {renderChat(row.chat, nowMs)}
      </ChatRailOrderItem>
    : fullConversation(row.chat) ? <ChatRailOrderItem key={row.chat.id} id={row.chat.id} kind="chat" group={`project:${projectId}`}>
        {renderChat(fullConversation(row.chat)!, nowMs)}
      </ChatRailOrderItem>
    : <div key={row.chat.id} className="matrix-web-chat-row-item" data-current={activeChatId === row.chat.id}>
        <button type="button" aria-current={activeChatId === row.chat.id ? "page" : undefined}
          className={`matrix-web-chat-row flex w-full items-center rounded-lg text-left focus-visible:outline-2 focus-visible:outline-primary ${mobile ? "py-3" : "py-2"}`}
          onClick={() => onSelectChat(row.chat.id)}>
          <span className="matrix-web-chat-title flex min-w-0 flex-1"><OverflowingChatTitle title={activeChatId === row.chat.id && activeChatTitle || row.chat.title} /></span>
        </button>
      </div>)}</>;
}

export function ProjectChatStatus({ rowCount, loading, error, hasMore, mobile, filtered, retry }: {
  rowCount: number; loading: boolean; error: boolean; hasMore: boolean; mobile: boolean; filtered: boolean; retry(): void;
}) {
  return <>
    {loading && rowCount === 0 ? <p role="status" className="matrix-web-project-note">Loading chats…</p> : null}
    {error ? <div className="matrix-web-project-note">
      <p role="alert">Project chats could not be loaded.</p>
      <Button variant="ghost" size="sm" type="button" className="matrix-web-project-more" data-mobile={mobile || undefined} onClick={retry}>Retry chats</Button>
    </div> : null}
    {/* One quiet line, as on Electron Desktop. */}
    {!loading && !error && !hasMore && rowCount === 0 ? <p className="matrix-web-project-note">
      {filtered ? "No matching chats in this project." : "No chats in this project yet."}
    </p> : null}
  </>;
}

export function ProjectChatPaging({ projectName, hiddenCount, loading, error, hasMore, capped, mobile, showMore, loadMore }: {
  projectName: string; hiddenCount: number; loading: boolean; error: boolean; hasMore: boolean; capped: boolean; mobile: boolean;
  showMore(): void; loadMore(): void;
}) {
  return <>
    {hiddenCount > 0 ? <Button variant="ghost" size="sm" type="button" aria-label={`Show more ${projectName} chats`} className="matrix-web-project-more"
      data-mobile={mobile || undefined} disabled={loading} onClick={() => { showMore(); if (hasMore) loadMore(); }}>Show more</Button> : null}
    {!loading && !error && hiddenCount <= 0 && hasMore ? <Button variant="ghost" size="sm" type="button" className="matrix-web-project-more"
      data-mobile={mobile || undefined} aria-label={`Show more ${projectName} chats`} onClick={() => { showMore(); loadMore(); }}>Show more</Button> : null}
    {hiddenCount <= 0 && capped ? <p className="matrix-web-project-note">More chats can be found through search.</p> : null}
  </>;
}
