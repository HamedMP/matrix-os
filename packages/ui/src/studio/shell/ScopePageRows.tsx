import type { KeyboardEvent, ReactElement, ReactNode } from "react";
import { GitPullRequest } from "lucide-react";
import type { AttentionAction, AttentionItemRef } from "@matrix-os/contracts/studio";
import { Button } from "../../Button.js";
import { isAgentLogoKind } from "../../agent-logo-kind.js";
import { STUDIO_KIND_ICONS } from "../icon-map.js";
import { Status } from "../primitives/Status.js";
import type { SidebarRow } from "../model/session-tree.js";
import { PaneAgentMark } from "./StudioPaneHeader.js";
import { StudioAttentionActions, StudioInboxActionButtons, type InboxAction } from "./StudioInbox.js";

/**
 * The scope pages' item list (Figma 97.3, 97.5): the rows the sidebar renders for the scope's group (shelf subheaders,
 * nested agents, span chips, "+N" and "↳"), as a page list with inline Open and attention actions. Rows open through the
 * host's sidebar opener, so a page row and its sidebar row do the same thing.
 */

export type ScopeItemRow = Extract<SidebarRow, { type: "session" | "chat" }>;
/** A row element a context menu can wrap (the sidebar's RegistryRowMenu adds its key handler). */
export type ScopeRowElement = ReactElement<{ onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void }>;

export interface ScopeRowsActions {
  /** The host's sidebar row opener (settle-on-visit included). */
  onOpen: (row: SidebarRow) => void;
  /** The host's row context menu (the sidebar's), so right-click offers the same entries. */
  wrapRow?: (row: SidebarRow, element: ScopeRowElement) => ReactNode;
  /** Snooze / Archive on a row's attention item; absent while the attention source is not live. */
  onAttention?: (ref: AttentionItemRef, action: AttentionAction) => void;
  /** A capped shelf's "Show more" / "Show less" (its row key). */
  onShowMore?: (key: string) => void;
  /** The Inbox's actions for a row's item (Approve, Open logs, Restart, …, Open); empty keeps plain Open. */
  actionsFor?: (row: ScopeItemRow) => readonly InboxAction[];
  /** A row's subline in place of its own (a pending approval's summary); null keeps it. */
  detailFor?: (row: ScopeItemRow) => string | null;
}

interface ScopeRowsProps extends ScopeRowsActions {
  label: string;
  rows: readonly SidebarRow[];
  attention: Readonly<Record<string, AttentionItemRef>>;
  /** Extra links after a row's subline (the computer page's "space factory"). */
  extra?: (row: ScopeItemRow) => ReactNode;
}

const isItem = (row: SidebarRow): row is ScopeItemRow => row.type === "session" || row.type === "chat";

function ItemIcon({ row }: { row: ScopeItemRow }) {
  const raw = row.type === "session" ? row.session.agent : null;
  const agent = raw === "claude-code" ? "claude" : raw;
  if (agent && isAgentLogoKind(agent)) return <span className="st-scope-item-icon"><PaneAgentMark agent={agent} size={16} /></span>;
  const Icon = row.type === "chat" ? STUDIO_KIND_ICONS.chat : row.node ? STUDIO_KIND_ICONS.bot : STUDIO_KIND_ICONS.terminal;
  return <span className="st-scope-item-icon" aria-hidden><Icon strokeWidth={1.75} /></span>;
}

function subline(row: ScopeItemRow): string {
  if (row.type === "chat") return ["chat", row.chat.meta].filter(Boolean).join(" · ");
  const parts = [
    row.linkTo ? `↳ ${row.linkTo.label}` : "",
    row.node ? (row.node.role === "subagent" ? "subagent" : row.node.project ?? "") : "",
    row.session.process ?? "",
    row.session.meta ?? "",
  ];
  return parts.filter(Boolean).join(" · ");
}

/** What an item row shows, from its sidebar row (chat or session). */
function rowFacts(row: ScopeItemRow) {
  if (row.type === "chat") return { title: row.chat.title, status: row.chat.status, inert: false, offline: false, extraSpaces: undefined };
  return { title: row.session.title, status: row.session.status, inert: Boolean(row.inert), offline: Boolean(row.offline), extraSpaces: row.extraSpaces };
}

/** "api-soak, failed, build-server": the row's accessible name. */
const rowName = (row: ScopeItemRow, title: string, offline: boolean) => [title, row.failed ? "failed" : "", row.computerChip ?? "", offline ? "offline" : ""].filter(Boolean).join(", ");

function ItemRow({ row, indent, attentionRef, actions, extra }: { row: ScopeItemRow; indent: number; attentionRef?: AttentionItemRef; actions: ScopeRowsActions; extra?: ReactNode }) {
  const { title, status, inert, offline, extraSpaces } = rowFacts(row);
  const open = inert ? undefined : () => actions.onOpen(row);
  const detail = actions.detailFor?.(row) ?? null;
  const element = (
    <li className="st-scope-item" aria-label={rowName(row, title, offline)} data-failed={row.failed ? "true" : undefined} data-dim={offline ? "true" : undefined}
      style={indent > 0 ? { paddingLeft: `calc(12px + ${indent} * 20px)` } : undefined}>
      <ItemIcon row={row} />
      <ItemBody title={title} sub={detail ?? subline(row)} extra={extra} failed={Boolean(row.failed) && !detail} onOpen={open} />
      <ItemTail extraSpaces={extraSpaces} chip={row.computerChip} onOpen={open} hosted={actions.actionsFor?.(row) ?? []} attentionRef={attentionRef} onAttention={actions.onAttention} />
      {row.review ? <GitPullRequest className="st-scope-item-pr" role="img" aria-label="Open pull request" strokeWidth={1.75} /> : <Status status={status} />}
    </li>
  );
  return <>{actions.wrapRow ? actions.wrapRow(row, element) : element}</>;
}

function ItemTail({ extraSpaces, chip, onOpen, hosted, attentionRef, onAttention }: {
  extraSpaces?: number; chip?: string; onOpen?: () => void; hosted: readonly InboxAction[]; attentionRef?: AttentionItemRef; onAttention?: ScopeRowsActions["onAttention"];
}) {
  return (
    <>
      {extraSpaces ? <span className="st-scope-item-tag">+{extraSpaces} {extraSpaces === 1 ? "space" : "spaces"}</span> : null}
      {chip ? <span className="st-scope-item-chip">{chip}</span> : null}
      <div className="st-scope-item-actions">
        {/* The Inbox's actions end with their own Open; otherwise plain Open. */}
        {hosted.length > 0 ? <StudioInboxActionButtons actions={hosted} />
          : onOpen ? <Button tone="studio" size="sm" variant="outline" onClick={onOpen}>Open</Button> : null}
        {attentionRef && onAttention ? <StudioAttentionActions place="waiting" onAction={(action) => onAttention(attentionRef, action)} /> : null}
      </div>
    </>
  );
}

function ItemBody({ title, sub, extra, failed, onOpen }: { title: string; sub: string; extra?: ReactNode; failed: boolean; onOpen?: () => void }) {
  return (
    <div className="st-scope-item-body">
      {onOpen ? <button type="button" className="st-scope-item-title" onClick={onOpen}>{title}</button> : <span className="st-scope-item-title">{title}</span>}
      {sub || extra ? <span className="st-scope-item-sub" data-tone={failed ? "failed" : undefined}>{sub}{extra}</span> : null}
    </div>
  );
}

/** The list (one `ul`): subheaders for shelves and sub-groups, item rows indented by nesting, and Show more. */
export function ScopePageRows({ label, rows, attention, extra, ...actions }: ScopeRowsProps) {
  const itemDepths = rows.filter(isItem).map((row) => row.depth);
  const base = itemDepths.length > 0 ? Math.min(...itemDepths) : 0;
  return (
    // Titles carry prompt text and project names: keep them out of session replay.
    <ul className="st-scope-list ph-no-capture" aria-label={label}>
      {rows.map((row) => {
        if (isItem(row)) return <ItemRow key={row.key} row={row} indent={Math.max(0, row.depth - base)} attentionRef={attention[row.key]} actions={actions} extra={extra?.(row)} />;
        if (row.type === "group") {
          return (
            <li key={row.key} className="st-scope-subheader" data-group={row.group}>
              <h3 className="st-scope-subheader-title">
                {row.shelf ? <span className="st-scope-shelf-dot" data-shelf={row.shelf} aria-hidden /> : null}
                <span>{row.label}</span>
                {row.count === undefined ? null : <span className="st-scope-count">{row.count}</span>}
              </h3>
            </li>
          );
        }
        if (row.type === "more" && actions.onShowMore) {
          const onShowMore = actions.onShowMore;
          return (
            <li key={row.key} className="st-scope-more">
              <Button tone="studio" variant="ghost" size="sm" onClick={() => onShowMore(row.key)}>{row.expanded ? "Show less" : `Show ${row.hidden} more`}</Button>
            </li>
          );
        }
        return null;
      })}
    </ul>
  );
}
