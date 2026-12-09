/**
 * The left rail: the unified inbox, then each account with its folder tree.
 * Folders show unread counts and accept dragged conversations.
 */
import { useState, type DragEvent, type ReactNode } from "react";
import { AlertCircle, ArrowUp, CircleAlert, File, Folder, House, Inbox, Package, Star, Trash2 } from "lucide-react";
import { Skeleton, initialsFor } from "../../../_shared/office-ui";
import type { MailFolder, MailFolderRole } from "../../../_shared/office-accounts/types/mail";
import { selectFolderTree, selectInboxUnread, type AccountState, type FolderNode, type MailState, type ViewDescriptor } from "../model";
import { useMailUi } from "./context";
import { decodeThreadDrag, dropActionFor, performDrop, THREAD_DRAG_TYPE } from "./drag";

const ROLE_ICONS: Record<MailFolderRole, ReactNode> = {
  inbox: <Inbox size={14} />,
  starred: <Star size={14} />,
  drafts: <File size={14} />,
  sent: <ArrowUp size={14} />,
  archive: <Package size={14} />,
  spam: <CircleAlert size={14} />,
  trash: <Trash2 size={14} />,
  custom: <Folder size={14} />,
};

/** The folders the home nav lists (Figma H.3), in order. */
const HOME_NAV_ROLES: readonly MailFolderRole[] = ["inbox", "starred", "drafts", "sent", "archive"];

function isActive(state: MailState, descriptor: ViewDescriptor): boolean {
  const view = state.views[state.activeView]?.descriptor;
  if (!view || view.kind !== descriptor.kind) return false;
  if (view.kind === "unified" && descriptor.kind === "unified") return view.role === descriptor.role;
  if (view.kind === "folder" && descriptor.kind === "folder") return view.accountId === descriptor.accountId && view.folderId === descriptor.folderId;
  return false;
}

interface FolderRowProps {
  state: MailState;
  accountId: string;
  node: FolderNode;
}

function FolderRow({ state, accountId, node }: FolderRowProps) {
  const { store, dragKeys, notify, leaveHome } = useMailUi();
  const [over, setOver] = useState(false);
  const { folder } = node;
  const descriptor: ViewDescriptor = { kind: "folder", accountId, folderId: folder.id };
  // With one account the unified inbox is that account's inbox.
  const active = isActive(state, descriptor)
    || (state.accounts.length === 1 && folder.role !== "custom" && isActive(state, { kind: "unified", role: folder.role }));
  const unread = folder.unreadCount ?? 0;

  const accepts = () => dropActionFor(state, accountId, folder, dragKeys.current).kind !== "none";
  const onDragOver = (event: DragEvent) => {
    if (!event.dataTransfer.types.includes(THREAD_DRAG_TYPE) || !accepts()) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    if (!over) setOver(true);
  };
  const onDrop = (event: DragEvent) => {
    setOver(false);
    const keys = decodeThreadDrag(event.dataTransfer.getData(THREAD_DRAG_TYPE));
    const action = dropActionFor(state, accountId, folder, keys);
    if (action.kind === "none") return;
    event.preventDefault();
    dragKeys.current = [];
    void performDrop(store, action, keys).then((ok) => {
      if (ok && action.kind === "move") notify(`Moved to ${folder.name}`, "success");
    });
  };

  return (
    <li>
      <button
        type="button"
        className={`mail-folder${active ? " is-active" : ""}${over ? " is-drop-target" : ""}`}
        style={node.depth > 0 ? { paddingInlineStart: 8 + node.depth * 16 } : undefined}
        aria-current={active ? "page" : undefined}
        data-folder-id={folder.id}
        onClick={() => {
          leaveHome?.();
          void store.openView(descriptor);
        }}
        onDragOver={onDragOver}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
      >
        <span className="mail-folder__icon" aria-hidden="true">{ROLE_ICONS[folder.role]}</span>
        <span className="mail-folder__name">{folder.name}</span>
        {unread > 0 && <span className="mail-folder__count" aria-label={`${unread} unread`}>{unread > 999 ? "999+" : unread}</span>}
      </button>
      {node.children.length > 0 && (
        <ul className="mail-folder-list">
          {node.children.map((child) => <FolderRow key={child.folder.id} state={state} accountId={accountId} node={child} />)}
        </ul>
      )}
    </li>
  );
}

function AccountSection({ state, entry }: { state: MailState; entry: AccountState }) {
  const { store } = useMailUi();
  const { account } = entry;
  const tree = selectFolderTree(state.folders[account.id]);
  const loading = entry.foldersStatus === "loading" && tree.length === 0;
  return (
    <section className="mail-account" aria-label={account.displayName}>
      <header className="mail-account__header">
        <span className="mail-account__avatar" aria-hidden="true">{initialsFor(account.displayName || account.address)}</span>
        <span className="mail-account__name">
          <span className="mail-account__title">{account.displayName}</span>
          {account.displayName !== account.address && <span className="mail-account__address">{account.address}</span>}
        </span>
        <span className="mail-account__provider">{account.provider === "gmail" ? "Gmail" : "Outlook"}</span>
      </header>
      {loading && <div className="mail-account__loading"><Skeleton lines={5} /></div>}
      {entry.foldersStatus === "error" && tree.length === 0 && (
        <div className="mail-pane-error" role="alert">
          <AlertCircle size={14} aria-hidden="true" />
          <span>{entry.foldersError?.message ?? "Folders could not be loaded."}</span>
          <button type="button" className="oui-button oui-button--ghost" onClick={() => void store.loadFolders(account.id)}>Retry</button>
        </div>
      )}
      {tree.length > 0 && (
        <ul className="mail-folder-list">
          {tree.map((node) => <FolderRow key={node.folder.id} state={state} accountId={account.id} node={node} />)}
        </ul>
      )}
    </section>
  );
}

/** The Mail home's nav (Figma H.3 `3166:135084`): Home, then the main folders of the chosen mailbox. */
function HomeNav({ state, accountId, onHome }: { state: MailState; accountId: string | undefined; onHome: () => void }) {
  const { store, leaveHome } = useMailUi();
  const id = accountId ?? state.accounts[0]?.account.id;
  const folders = id ? state.folders[id] ?? [] : [];
  const entries = HOME_NAV_ROLES.flatMap((role) => {
    const folder = folders.find((candidate) => candidate.role === role);
    return folder ? [folder] : [];
  });
  return (
    <nav className="mail-rail mail-rail--home" aria-label="Mailboxes">
      <button type="button" className="mail-folder is-active" aria-current="page" onClick={onHome}>
        <span className="mail-folder__icon" aria-hidden="true"><House size={14} /></span>
        <span className="mail-folder__name">Home</span>
      </button>
      {id && entries.map((folder) => {
        const unread = folder.unreadCount ?? 0;
        return (
          <button
            key={folder.id}
            type="button"
            className="mail-folder"
            data-folder-id={folder.id}
            onClick={() => {
              leaveHome?.();
              void store.openView({ kind: "folder", accountId: id, folderId: folder.id });
            }}
          >
            <span className="mail-folder__icon" aria-hidden="true">{ROLE_ICONS[folder.role]}</span>
            <span className="mail-folder__name">{folder.name}</span>
            {unread > 0 && <span className="mail-folder__count" aria-label={`${unread} unread`}>{unread > 999 ? "999+" : unread}</span>}
          </button>
        );
      })}
    </nav>
  );
}

export interface FolderRailProps {
  state: MailState;
  homeActive?: boolean;
  onHome?: () => void;
  comingSoon?: readonly string[];
  /** The mailbox the home shows; defaults to the first account. */
  homeAccountId?: string;
}

export function FolderRail({ state, homeActive = false, onHome, comingSoon = [], homeAccountId }: FolderRailProps) {
  const { store, leaveHome } = useMailUi();
  const unified: ViewDescriptor = { kind: "unified", role: "inbox" };
  const unread = Object.values(selectInboxUnread(state)).reduce((sum, n) => sum + n, 0);
  const active = !homeActive && isActive(state, unified);
  if (homeActive && onHome) return <HomeNav state={state} accountId={homeAccountId} onHome={onHome} />;
  return (
    <nav className="mail-rail" aria-label="Mailboxes">
      {onHome && (
        <button type="button" className={`mail-folder mail-folder--unified${homeActive ? " is-active" : ""}`} aria-current={homeActive ? "page" : undefined} onClick={onHome}>
          <span className="mail-folder__icon" aria-hidden="true"><House size={15} /></span>
          <span className="mail-folder__name">Home</span>
        </button>
      )}
      {state.accounts.length > 1 && (
        <button
          type="button"
          className={`mail-folder mail-folder--unified${active ? " is-active" : ""}`}
          aria-current={active ? "page" : undefined}
          onClick={() => {
            leaveHome?.();
            void store.openView(unified);
          }}
        >
          <span className="mail-folder__icon" aria-hidden="true"><Inbox size={15} /></span>
          <span className="mail-folder__name">All inboxes</span>
          {unread > 0 && <span className="mail-folder__count" aria-label={`${unread} unread`}>{unread > 999 ? "999+" : unread}</span>}
        </button>
      )}
      {state.accounts.map((entry) => <AccountSection key={entry.account.id} state={state} entry={entry} />)}
      {comingSoon.map((label) => (
        <section key={label} className="mail-account mail-account--soon" aria-label={label}>
          <header className="mail-account__header">
            <span className="mail-account__name"><span className="mail-account__title">{label}</span></span>
            <span className="mail-account__provider">Outlook</span>
          </header>
          <p className="mail-account__soon">Outlook mail is coming soon</p>
        </section>
      ))}
    </nav>
  );
}

/** Folders of one account a conversation can be moved to, for menus. */
export function moveTargets(folders: readonly MailFolder[] | undefined): MailFolder[] {
  return (folders ?? []).filter((folder) => !folder.virtual && folder.role !== "drafts" && folder.role !== "sent" && folder.role !== "spam");
}
