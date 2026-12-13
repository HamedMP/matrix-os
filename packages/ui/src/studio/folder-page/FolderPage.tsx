import { EditPlaceIcon } from "../shell/LibraryAppearance.js";
import { PlaceTitle, type RenamePlace } from "../shell/PlaceTitle.js";
import type { ReactNode } from "react";
import { ArrowRight, Bot, ExternalLink, Folder, FolderOpen, MessageSquare, Plus, Sparkles, Terminal } from "lucide-react";
import { Button } from "../../Button.js";
import type { StudioStatusKind } from "../icon-map.js";
import { AgentMark } from "../primitives/AgentMark.js";
import type { AgentMarkKind } from "../primitives/primitive-model.js";
import { PageTabs } from "../primitives/PageTab.js";
import { Status } from "../primitives/Status.js";
import type { FolderChatState } from "./use-folder-chat.js";

import "./folder-page.css";

export const FOLDER_SOURCE_CONTROL_TAB = "source-control";

export interface FolderLiveItem {
  id: string;
  kind: "agent" | "terminal" | "chat";
  /** The coding agent behind an agent row, for its mark. */
  agent?: AgentMarkKind;
  title: string;
  /** "agent · editing clean.py", "terminal · zsh", "chat · yesterday". */
  detail: string;
  status: StudioStatusKind;
}

export interface FolderPageTab {
  id: string;
  label: string;
  count?: number;
  content: ReactNode;
}

export interface FolderPageProps {
  projectTitle?: {row?:import("../model/sidebar-v1.js").StudioSidebarV1ScopeRow;name:string;rename?:RenamePlace};
  computerName: string;
  /** Home-relative folder ("" = home), e.g. "code/kiki-tools". */
  path: string;
  /** Entries in the folder; 0 shows the empty start (99.3); null while unknown. */
  itemCount: number | null;
  /** A git work tree, with its branch when the host knows it. */
  git: { branch?: string } | null;
  /** Whether the folder has project metadata (board, docs, people…). Null while its metadata is unknown. */
  hasMetadata: boolean | null;
  /** The host's tabs in order: Files first, then Work and any metadata tabs (96.x). */
  tabs: readonly FolderPageTab[];
  activeTab: string;
  onTabChange(id: string): void;
  live: readonly FolderLiveItem[];
  onOpenLive?(id: string): void;
  onOpenWork?(): void;
  onNew?(): void;
  onOpenTerminal?(): void;
  onShowInFiles?(): void;
  onBrowseFolders?(): void;
  onStartAgent?(): void;
  startAgentAction?: ReactNode;
  onNewChat?(): void;
  newChatStatus?: FolderChatState;
  /** The host's Share… control (100.1), last in the header actions. */
  share?: ReactNode;
}

function segments(path: string): string[] {
  return path.split("/").filter(Boolean);
}

function displayPath(path: string): string {
  return path ? `~/${path}` : "~";
}

function subtitle({ path, computerName, itemCount, git }: Pick<FolderPageProps, "path" | "computerName" | "itemCount" | "git">): string {
  const parts = [displayPath(path), computerName];
  if (itemCount === 0) parts.push("empty");
  else {
    if (itemCount !== null) parts.push(`${itemCount} ${itemCount === 1 ? "item" : "items"}`);
    parts.push(git ? git.branch ?? "git repo" : "not a git repo");
  }
  return parts.join(" · ");
}

function LiveIcon({ item }: { item: FolderLiveItem }) {
  if (item.kind === "agent") return item.agent ? <AgentMark agent={item.agent} /> : <Bot aria-hidden />;
  return item.kind === "terminal" ? <Terminal aria-hidden /> : <MessageSquare aria-hidden />;
}

function EmptyFolder({ name, hasMetadata, onOpenTerminal, onStartAgent, startAgentAction, onNewChat, newChatStatus }: Pick<FolderPageProps, "hasMetadata" | "onOpenTerminal" | "onStartAgent" | "startAgentAction" | "onNewChat" | "newChatStatus"> & { name: string }) {
  return (
    <>
      <section className="st-folder-empty" aria-label={`${name} is empty`}>
        <span className="st-empty-glyph" aria-hidden><Folder strokeWidth={1.75} /></span>
        <h2 className="st-folder-empty-title">{name} is empty</h2>
        <p className="st-folder-empty-desc">Start something in it. Whatever runs here shows up in this folder.</p>
        <div className="st-folder-empty-actions">
          {onOpenTerminal ? <Button tone="studio" variant="primary" size="sm" onClick={onOpenTerminal}><Terminal aria-hidden />Open terminal here</Button> : null}
          {startAgentAction ?? (onStartAgent ? <Button tone="studio" variant="outline" size="sm" onClick={onStartAgent}><Bot aria-hidden />Start an agent</Button> : null)}
          {onNewChat ? <Button tone="studio" variant="outline" size="sm" onClick={onNewChat} disabled={newChatStatus === "pending"} aria-busy={newChatStatus === "pending" || undefined}><MessageSquare aria-hidden />New chat</Button> : null}
        </div>
        {onNewChat && newChatStatus === "error" ? <p className="st-folder-empty-desc" role="alert">Couldn’t open a chat in this folder. Try again.</p> : null}
        <p className="st-folder-empty-drop">or drop files here</p>
      </section>
      {hasMetadata === false ? (
        <p className="st-folder-note"><Sparkles aria-hidden />This folder is all a project is. Tabs for Board, Docs and People appear on their own the first time you use them here; there is no setup step.</p>
      ) : null}
    </>
  );
}

function FolderAside({ live, hasMetadata, onOpenLive, onOpenWork }: Pick<FolderPageProps, "live" | "hasMetadata" | "onOpenLive" | "onOpenWork">) {
  return (
    <aside className="st-folder-aside">
      {live.length > 0 ? (
        <section className="st-folder-card" aria-label="Live in this folder">
          <div className="st-folder-card-head">
            <h2 className="st-folder-card-title">Live in this folder <span className="st-folder-card-count">{live.length}</span></h2>
            {onOpenWork ? <button type="button" className="st-folder-card-link" onClick={onOpenWork}>Work<ArrowRight aria-hidden /></button> : null}
          </div>
          <ul className="st-folder-live">
            {live.map((item) => (
              <li key={item.id}>
                <button type="button" className="st-folder-live-row" onClick={() => onOpenLive?.(item.id)} disabled={!onOpenLive}>
                  <span className="st-folder-live-icon"><LiveIcon item={item} /></span>
                  <span className="st-folder-live-text"><span className="st-folder-live-title">{item.title}</span><span className="st-folder-live-detail">{item.detail}</span></span>
                  <Status status={item.status} />
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {hasMetadata === false ? (
        <section className="st-folder-card" aria-label="More tabs as it grows">
          <h2 className="st-folder-card-title">More tabs as it grows</h2>
          <p className="st-folder-card-text">There is no separate project. When this folder gets a board, docs or people, those tabs appear here.</p>
          <p className="st-folder-card-fine">A project is simply a folder with that metadata.</p>
        </section>
      ) : null}
    </aside>
  );
}

function FolderActions({ empty, onNew, onOpenTerminal, onShowInFiles, onBrowseFolders, share }: Pick<FolderPageProps, "onNew" | "onOpenTerminal" | "onShowInFiles" | "onBrowseFolders" | "share"> & { empty: boolean }) {
  return (
    <div className="st-folder-actions">
      {onNew ? <Button tone="studio" variant="outline" size="sm" onClick={onNew}><Plus aria-hidden />New</Button> : null}
      {onOpenTerminal ? (
        <Button tone="studio" variant={empty ? "primary" : "outline"} size="sm" onClick={onOpenTerminal}><Terminal aria-hidden />Open terminal here</Button>
      ) : null}
      {!empty && onShowInFiles ? <Button tone="studio" variant="outline" size="sm" onClick={onShowInFiles}><ExternalLink aria-hidden />Show in Files</Button> : null}
      {onBrowseFolders ? <Button tone="studio" variant="outline" size="sm" onClick={onBrowseFolders}><FolderOpen aria-hidden />Browse folders</Button> : null}
      {share}
    </div>
  );
}

/**
 * Figma 99.1 `3613:6` folder page and 99.3 `3614:682` empty folder (Hamed 14:4x: a project is a folder with metadata,
 * so this is also the 96.x project page shell). The host supplies the tabs (WS-9's Files, Work, metadata tabs) and
 * what is live in the folder; the page owns the header, actions, empty start and the growth note.
 */
export function FolderPage(props: FolderPageProps) {
  const { computerName, path, itemCount, hasMetadata, tabs, activeTab, onTabChange, live } = props;
  const name = segments(path).at(-1) ?? "~";
  const empty = itemCount === 0;
  const active = tabs.find((tab) => tab.id === activeTab) ?? tabs[0];
  const showEmpty = empty && active?.id === "files";
  const showAside = active?.id !== FOLDER_SOURCE_CONTROL_TAB && !empty && (live.length > 0 || hasMetadata === false);
  return (
    <div className="st-folder-page">
      <nav className="st-folder-crumbs" aria-label="Folder path">
        {[computerName, "~", ...segments(path)].map((part, index, all) => (
          <span key={`${index}-${part}`} className="st-folder-crumb">
            {part}
            {index < all.length - 1 ? <span aria-hidden className="st-folder-crumb-sep">›</span> : null}
          </span>
        ))}
      </nav>
      <header className="st-folder-head">
        {props.projectTitle?.row ? <EditPlaceIcon row={props.projectTitle.row}/> : <span className="st-folder-tile" aria-hidden><Folder /></span>}
        <div className="st-folder-titles">
          <PlaceTitle className="st-folder-title" kind="Project" title={props.projectTitle?.name ?? name} rename={props.projectTitle?.rename} />
          <p className="st-folder-sub">{subtitle(props)}</p>
        </div>
        <FolderActions {...props} empty={empty} />
      </header>
      <PageTabs label="Folder" value={active?.id ?? ""} onChange={onTabChange}
        items={tabs.map((tab) => ({ id: tab.id, label: tab.label, ...(tab.count !== undefined ? { badge: tab.count } : {}) }))} />
      <div className="st-folder-body" data-with-aside={showAside ? "true" : undefined}>
        <div className="st-folder-main">
          {showEmpty ? <EmptyFolder {...props} name={name} /> : active?.content}
        </div>
        {showAside ? <FolderAside {...props} /> : null}
      </div>
    </div>
  );
}
