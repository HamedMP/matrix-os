import { createContext, useContext, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { SectionLoading } from "../../studio-section/SectionStates.js";
import { Archive, ArchiveRestore, Check, ChevronDown, Clock, GitPullRequest, Inbox, Layers, RotateCcw, Sun, type LucideIcon } from "lucide-react";
import { ATTENTION_IDLE_SETTLE_DEFAULT_DAYS, type AttentionAction, type StudioTabRef } from "@matrix-os/contracts/studio";
import { Button } from "../../Button.js";
import { isAgentLogoKind } from "../../agent-logo-kind.js";
import { STUDIO_KIND_ICONS, STUDIO_STATUS_ICONS } from "../icon-map.js";
import { Kbd } from "../primitives/Kbd.js";
import { PageTabs } from "../primitives/PageTab.js";
import { Pill } from "../primitives/Pill.js";
import type { PillTone } from "../primitives/primitive-model.js";
import { platformShortcut } from "../model/shortcuts.js";
import { snoozePresets } from "../model/attention-snooze.js";
import { buildInboxModel, inboxItemSubline, INBOX_LIMIT, INBOX_TABS, type InboxItem, type InboxModel, type InboxSection, type InboxSectionId, type InboxTabId } from "../model/inbox-model.js";
import type { SidebarSources } from "../model/sidebar-model.js";
import { registerTabSurface, studioCommands, tabSurfaces, type TabSurfaceProps } from "../registry/registries.js";
import { studioHost } from "../registry/studio-host.js";
import { runAttentionAction, type AttentionNotify } from "./attention-actions.js";
import type { InboxApprovalsAdapter } from "./inbox-approvals.js";
import type { InboxTerminalOps } from "./inbox-terminal-actions.js";
import { useInboxRowActions } from "./inbox-row-actions.js";
import { EmptyState } from "./EmptyState.js";
import { useInboxHistory } from "./inbox-history.js";
import type { StudioInboxInvitationsView } from "./inbox-invitations.js";
import { StudioInboxInvitationsPanel, StudioInboxInvitationsSection } from "./StudioInboxInvitations.js";
import { Menu, type MenuSection } from "./Menu.js";
import { PaneAgentMark } from "./StudioPaneHeader.js";
import type { StudioAttention } from "./studio-attention.js";
import { NEXT_NEEDING_YOU_SHORTCUT, NOTHING_NEEDS_YOU_MESSAGE } from "./use-next-needing-you-command.js";

/**
 * Sidebar slice 1c (Figma 97.9 `3620:2` Home · Inbox): the cross-computer Inbox page. Self-contained: hosts hand it a
 * model (or, through the registered tab surface, their sidebar sources) and row actions; it renders the header, the
 * page tabs, the sections and the empty states with Studio primitives. With a live attention source (attention-shelves
 * spec) it adds Snoozed, Settled today and Archive with paged history, per-row Snooze / Wake / Archive / Unarchive /
 * Unsettle, and the settle footer.
 */

/** A row action a host supplies ("Approve", "Open logs"). `run` acts on the row it was built for. */
export interface InboxAction { id: string; label: string; icon?: LucideIcon; primary?: boolean; run: () => void }

/** One page of Settled today or Archive history (studio.attention.list). */
export interface InboxHistoryView { items: readonly InboxItem[]; hasMore: boolean; loading: boolean; failed: boolean; complete?: boolean }

/** The live attention parts of the Inbox; absent while the attention source is not live (signed out, unreachable). */
export interface InboxAttentionView {
  idleShelfDays: number;
  settled: InboxHistoryView;
  archive: InboxHistoryView;
  archivedTotal: number;
  onShowMore: (shelf: "settled" | "archive") => void;
  onAction: (item: InboxItem, action: AttentionAction) => void;
}

export interface StudioInboxProps {
  model: InboxModel;
  /** The default action (Open) and a title click. */
  onOpen: (item: InboxItem) => void;
  /** Host actions for a row; when it returns none, the row offers Open. */
  actionsFor?: (item: InboxItem) => readonly InboxAction[];
  /** A row's subline in place of its context (a pending approval's summary); null keeps the context. */
  detailFor?: (item: InboxItem) => string | null;
  onNextNeedingYou?: () => void;
  /** The computer filter (shown at 2+ computers); null is All computers. */
  onComputerChange?: (computerId: string | null) => void;
  /** A capped section's "Show N more". */
  onShowMore?: () => void;
  /** Initial tab (the whole inbox by default). */
  initialTab?: InboxTabId;
  attention?: InboxAttentionView | null;
  /** Spec 2789 100.7: Team invitations (an Invitations tab, and a section atop the whole inbox); absent without sharing. */
  invitations?: StudioInboxInvitationsView | null;
}

/** The Inbox's page tabs: the model's, plus Invitations while the host has a sharing source. */
type InboxPageTabId = InboxTabId | "invitations";

const SECTION_ICONS: Record<InboxSectionId, LucideIcon> = {
  "needs-you": STUDIO_STATUS_ICONS["needs-you"], review: GitPullRequest, snoozed: Clock, settled: Check,
};

const settleWhen = (days: number) => `when you open it, when its PR merges, or after ${days} idle ${days === 1 ? "day" : "days"}`;

function emptyFor(tab: InboxTabId, live: boolean, idleDays: number): { icon: LucideIcon; title: string; description: string } {
  switch (tab) {
    case "needs-you": return { icon: Inbox, title: NOTHING_NEEDS_YOU_MESSAGE, description: "Agents, terminals and chats waiting on you show here, from every computer." };
    case "review": return { icon: GitPullRequest, title: "Nothing to review", description: "Work with an open pull request shows here until it merges." };
    case "snoozed": return { icon: Clock, title: "Nothing snoozed", description: "Snoozed chats, terminals and agents wait here and come back at their wake time." };
    case "settled": return { icon: Check, title: "Nothing settled today", description: `A done item settles ${settleWhen(idleDays)}.` };
    default: return live
      ? { icon: Archive, title: "Nothing archived", description: "Archive puts a chat, terminal or agent out of the way. Unarchive brings it back." }
      : { icon: Archive, title: "Nothing archived here", description: "Archived chats and agents stay on their own pages. Archive is separate from Done and reversible." };
  }
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** "3 need you · 2 invitations · 1 to review · across 4 computers and 3 projects" (invitations only when there are some). */
export function inboxSubline(facts: InboxModel["facts"], invitations = 0): string {
  const where = [facts.computers > 0 ? plural(facts.computers, "computer") : "", facts.projects > 0 ? plural(facts.projects, "project") : ""].filter(Boolean).join(" and ");
  return [`${facts.needsYou} need you`, invitations > 0 ? plural(invitations, "invitation") : "", `${facts.review} to review`, where ? `across ${where}` : ""].filter(Boolean).join(" · ");
}

/** The settle footer (attention-shelves spec), shown only while settle and Archive are live. */
export function inboxSettleFooter(idleDays: number): string {
  return `Done settles on its own: ${settleWhen(idleDays)}. You can undo it. Archive is separate and reversible.`;
}

function ItemIcon({ item }: { item: InboxItem }) {
  const agent = item.agent === "claude-code" ? "claude" : item.agent;
  if (agent && isAgentLogoKind(agent)) return <span className="st-inbox-item-icon"><PaneAgentMark agent={agent} size={16} /></span>;
  const Icon = item.kind === "chat" ? STUDIO_KIND_ICONS.chat : item.kind === "agent" ? STUDIO_KIND_ICONS.bot : STUDIO_KIND_ICONS.terminal;
  return <span className="st-inbox-item-icon" aria-hidden><Icon strokeWidth={1.75} /></span>;
}

/** Where a row sits, which decides its attention actions. */
export type StudioAttentionPlace = "waiting" | "snoozed" | "settled" | "archive";
type AttentionPlace = StudioAttentionPlace;

/** A row's attention buttons (Snooze ▸ / Wake / Unsettle / Archive / Unarchive) for its place: the Inbox and the scope pages. */
export function StudioAttentionActions({ place, onAction }: { place: StudioAttentionPlace; onAction: (action: AttentionAction) => void }) {
  const run = (action: AttentionAction) => () => onAction(action);
  const archive = <Button tone="studio" size="sm" variant="outline" onClick={run({ type: "archive" })}><Archive aria-hidden strokeWidth={1.75} />Archive</Button>;
  switch (place) {
    case "waiting": {
      const sections: MenuSection[] = [{ id: "snooze", items: snoozePresets(Date.now()).map((preset) => ({ id: preset.id, label: preset.label, onSelect: run({ type: "snooze", until: preset.until }) })) }];
      return (
        <>
          <Menu sections={sections} label="Snooze until" align="end" trigger={
            <Button tone="studio" size="sm" variant="outline"><Clock aria-hidden strokeWidth={1.75} />Snooze</Button>
          } />
          {archive}
        </>
      );
    }
    case "snoozed": return <><Button tone="studio" size="sm" variant="outline" onClick={run({ type: "wake" })}><Sun aria-hidden strokeWidth={1.75} />Wake now</Button>{archive}</>;
    case "settled": return <><Button tone="studio" size="sm" variant="outline" onClick={run({ type: "unsettle" })}><RotateCcw aria-hidden strokeWidth={1.75} />Unsettle</Button>{archive}</>;
    default: return <Button tone="studio" size="sm" variant="outline" onClick={run({ type: "unarchive" })}><ArchiveRestore aria-hidden strokeWidth={1.75} />Unarchive</Button>;
  }
}

/** A row's per-row action buttons (Approve, Open logs, Restart, Reply, Open PR, Open): the Inbox and the scope pages. */
export function StudioInboxActionButtons({ actions }: { actions: readonly InboxAction[] }) {
  return (
    <>
      {actions.map((action) => (
        <Button key={action.id} tone="studio" size="sm" variant={action.primary ? "primary" : "outline"} onClick={action.run}>
          {action.icon ? <action.icon aria-hidden strokeWidth={1.75} /> : null}{action.label}
        </Button>
      ))}
    </>
  );
}

export interface StudioInboxRowProps {
  item: InboxItem;
  onOpen: (item: InboxItem) => void;
  actionsFor?: StudioInboxProps["actionsFor"];
  detailFor?: StudioInboxProps["detailFor"];
  attention?: { place: AttentionPlace; onAction: InboxAttentionView["onAction"] };
  /** A queue page's card (Figma 97.6): a status pill ("Needs you", "Failed") by the chip, and the actions underneath. */
  card?: { pill: string; tone: PillTone };
}

type RowProps = StudioInboxRowProps;

/** The host's actions for a row, else Open (nothing for an inert row). */
function rowActions(item: InboxItem, onOpen: RowProps["onOpen"], actionsFor: RowProps["actionsFor"]): readonly InboxAction[] {
  const hosted = actionsFor?.(item) ?? [];
  if (hosted.length > 0) return hosted;
  return item.inert ? [] : [{ id: "open", label: "Open", run: () => onOpen(item) }];
}

const rowName = (item: InboxItem) => [item.title, item.failed ? "failed" : "", item.computerChip ?? "", item.age ?? ""].filter(Boolean).join(", ");

/** The title (a button unless inert) and the subline: a host detail (an approval's summary), else context or a failure reason. */
function RowBody({ item, onOpen, detail }: { item: InboxItem; onOpen: RowProps["onOpen"]; detail: string | null }) {
  const sub = detail ?? inboxItemSubline(item).text;
  return (
    <div className="st-inbox-item-body">
      {item.inert ? <span className="st-inbox-item-title">{item.title}</span>
        : <button type="button" className="st-inbox-item-title" onClick={() => onOpen(item)}>{item.title}</button>}
      {sub ? <span className="st-inbox-item-sub" data-tone={item.failed && !detail ? "failed" : undefined}>{sub}</span> : null}
    </div>
  );
}

/** One Inbox row (a `<li>`): the Inbox's sections and history, and a queue page's cards. */
export function StudioInboxRow({ item, onOpen, actionsFor, detailFor, attention, card }: RowProps) {
  const actions = rowActions(item, onOpen, actionsFor);
  const shelf: ReactNode = attention && item.attentionRef ? <StudioAttentionActions place={attention.place} onAction={(action) => attention.onAction(item, action)} /> : null;
  // Never the age in the subline (it stays on the right).
  return (
    <li className="st-inbox-item" aria-label={rowName(item)} data-failed={item.failed ? "true" : undefined} data-variant={card ? "card" : undefined}>
      <ItemIcon item={item} />
      <RowBody item={item} onOpen={onOpen} detail={detailFor?.(item) ?? null} />
      {item.computerChip ? <span className="st-inbox-item-chip">{item.computerChip}</span> : null}
      {card ? <Pill tone={card.tone}>{card.pill}</Pill> : null}
      {actions.length > 0 || shelf ? (
        <div className="st-inbox-item-actions">
          <StudioInboxActionButtons actions={actions} />
          {shelf}
        </div>
      ) : null}
      {item.age ? <span className="st-inbox-item-age" aria-hidden>{item.age}</span> : null}
    </li>
  );
}

const SECTION_PLACE: Record<InboxSectionId, AttentionPlace> = { "needs-you": "waiting", review: "waiting", snoozed: "snoozed", settled: "settled" };

function SectionBlock({ section, onOpen, actionsFor, detailFor, onShowMore, onAction }: {
  section: InboxSection; onOpen: StudioInboxProps["onOpen"]; actionsFor: StudioInboxProps["actionsFor"]; detailFor: StudioInboxProps["detailFor"]; onShowMore: StudioInboxProps["onShowMore"]; onAction?: InboxAttentionView["onAction"];
}) {
  const Icon = SECTION_ICONS[section.id];
  const hidden = section.total - section.items.length;
  const attention = onAction ? { place: SECTION_PLACE[section.id], onAction } : undefined;
  return (
    <section className="st-inbox-section" data-section={section.id} aria-labelledby={`st-inbox-${section.id}`}>
      <h2 className="st-inbox-section-header" id={`st-inbox-${section.id}`}>
        <Icon aria-hidden strokeWidth={1.75} />
        <span>{section.label}</span>
        <span className="st-inbox-section-count">{section.total}</span>
      </h2>
      <ul className="st-inbox-list">
        {section.items.map((item) => <StudioInboxRow key={item.key} item={item} onOpen={onOpen} actionsFor={actionsFor} detailFor={detailFor} attention={attention} />)}
      </ul>
      {hidden > 0 && onShowMore ? (
        <Button tone="studio" variant="ghost" size="sm" className="st-inbox-more" onClick={onShowMore}>Show {hidden} more</Button>
      ) : null}
    </section>
  );
}

/** Settled today or Archive history: a list with Show more, the house empty state, or a quiet load error. */
export function StudioInboxHistoryPanel({ tab, label, view, attention, onOpen, actionsFor }: {
  tab: "settled" | "archive"; label?: string; view: InboxHistoryView;
  attention: Pick<InboxAttentionView, "idleShelfDays" | "onAction" | "onShowMore">;
  onOpen: StudioInboxProps["onOpen"]; actionsFor?: StudioInboxProps["actionsFor"];
}) {
  if (view.items.length === 0) {
    if (view.loading) return <p className="st-inbox-quiet" role="status">Loading…</p>;
    if (view.failed) return <EmptyState icon={tab === "settled" ? Check : Archive} title="Couldn't load this list" description="Check your connection, then open the tab again." />;
    const empty = emptyFor(tab, true, attention.idleShelfDays);
    return <EmptyState icon={empty.icon} title={label ? `Nothing ${label.toLowerCase()}` : empty.title} description={empty.description} />;
  }
  const row = { place: tab, onAction: attention.onAction } as const;
  return (
    // Titles carry prompt text and project names: keep them out of session replay.
    <div className="st-inbox-card ph-no-capture">
      <ul className="st-inbox-list" aria-label={label ?? (tab === "settled" ? "Settled today" : "Archive")}>
        {view.items.map((item) => <StudioInboxRow key={item.key} item={item} onOpen={onOpen} actionsFor={actionsFor} attention={row} />)}
      </ul>
      {view.failed ? <p className="st-inbox-quiet" role="status">Couldn't load more. Try again.</p> : null}
      {view.hasMore ? (
        <Button tone="studio" variant="ghost" size="sm" className="st-inbox-more" disabled={view.loading} onClick={() => attention.onShowMore(tab)}>Show more</Button>
      ) : null}
    </div>
  );
}

function ComputerFilter({ model, onChange }: { model: InboxModel; onChange?: (computerId: string | null) => void }) {
  if (model.computers.length < 2) return null;
  const current = model.computers.find((computer) => computer.id === model.computerId)?.label ?? "All computers";
  const sections: MenuSection[] = [{
    id: "computers", label: "Computer", radio: true,
    items: [
      { id: "all", label: "All computers", icon: Layers, checked: model.computerId === null, onSelect: () => onChange?.(null) },
      ...model.computers.map((computer) => ({ id: computer.id, label: computer.label, checked: computer.id === model.computerId, onSelect: () => onChange?.(computer.id) })),
    ],
  }];
  return (
    <Menu sections={sections} label="Computer" align="end" trigger={
      <button type="button" className="st-inbox-filter" aria-label={`Computer: ${current}`}>
        <span>{current}</span><ChevronDown aria-hidden strokeWidth={1.75} />
      </button>
    } />
  );
}

type InboxPageTab = { id: InboxPageTabId; label: string; sections: readonly InboxSectionId[] };

/** The page tabs and their counts. */
function inboxPageTabs(model: InboxModel, attention: InboxAttentionView | null, invitations: StudioInboxInvitationsView | null): { tabs: readonly InboxPageTab[]; counts: Record<InboxPageTabId, number> } {
  // ui-review: show only tabs with something real behind them. Needs you and Review always; without live attention,
  // Snoozed and Settled today once they hold items and no Archive. Live attention shows every tab.
  const modelTabs = attention ? INBOX_TABS : INBOX_TABS.filter((entry) => entry.id === "needs-you" || entry.id === "review" || (entry.id !== "archive" && model.counts[entry.id] > 0));
  // Figma 100.7: Invitations follows the whole inbox while the host has a sharing source.
  const tabs = invitations ? [modelTabs[0]!, { id: "invitations" as const, label: "Invitations", sections: [] }, ...modelTabs.slice(1)] : modelTabs;
  const base = attention ? { ...model.counts, settled: attention.settled.items.length, archive: attention.archivedTotal } : model.counts;
  return { tabs, counts: { ...base, invitations: invitations?.items.length ?? 0 } };
}

/** A tab's sections (the whole inbox leads with waiting invitations, Figma 100.7), or the tab's empty state. */
function SectionsPanel({ spec, model, lead, attention, onOpen, actionsFor, detailFor, onShowMore }: {
  spec: InboxPageTab; model: InboxModel; lead: StudioInboxInvitationsView | null; attention: InboxAttentionView | null;
} & Pick<StudioInboxProps, "onOpen" | "actionsFor" | "detailFor" | "onShowMore">) {
  const sections = spec.sections.map((id) => model.sections[id]).filter((section) => section.total > 0);
  if (sections.length === 0 && !lead) {
    const empty = emptyFor(spec.id === "invitations" ? "needs-you" : spec.id, Boolean(attention), attention?.idleShelfDays ?? ATTENTION_IDLE_SETTLE_DEFAULT_DAYS);
    return <EmptyState icon={empty.icon} title={empty.title} description={empty.description} />;
  }
  return (
    // Titles carry prompt text and project names: keep them out of session replay.
    <div className="st-inbox-card ph-no-capture">
      {lead ? <StudioInboxInvitationsSection view={lead} /> : null}
      {spec.id === "needs-you" && model.sections["needs-you"].total === 0 && !lead ? <p className="st-inbox-quiet">{NOTHING_NEEDS_YOU_MESSAGE}</p> : null}
      {sections.map((section) => <SectionBlock key={section.id} section={section} onOpen={onOpen} actionsFor={actionsFor} detailFor={detailFor} onShowMore={onShowMore} onAction={attention?.onAction} />)}
    </div>
  );
}

export function StudioInbox({ model, onOpen, actionsFor, detailFor, onNextNeedingYou, onComputerChange, onShowMore, initialTab = "needs-you", attention = null, invitations = null }: StudioInboxProps) {
  const [tab, setTab] = useState<InboxPageTabId>(initialTab);
  const { tabs, counts } = inboxPageTabs(model, attention, invitations);
  const invited = counts.invitations;
  const spec = tabs.find((entry) => entry.id === tab) ?? tabs[0]!;
  // A viewed tab that empties falls back to Needs you and stays there, even if the tab comes back later.
  if (spec.id !== tab) setTab(spec.id);
  const history = attention && (spec.id === "settled" || spec.id === "archive") ? spec.id : null;
  return (
    <div className="st-inbox">
      <nav className="st-inbox-crumbs" aria-label="Breadcrumb"><span>Home</span></nav>
      <header className="st-inbox-header">
        <span className="st-inbox-glyph" aria-hidden><Inbox strokeWidth={1.75} /></span>
        <div className="st-inbox-heading">
          <h1 className="st-inbox-title">Inbox</h1>
          <p className="st-inbox-subline">{inboxSubline(model.facts, invited)}</p>
        </div>
        <div className="st-inbox-header-actions">
          <ComputerFilter model={model} onChange={onComputerChange} />
          {onNextNeedingYou ? (
            <Button tone="studio" variant="primary" size="sm" onClick={onNextNeedingYou}>
              Next needing you<Kbd shortcut={platformShortcut(NEXT_NEEDING_YOU_SHORTCUT)} />
            </Button>
          ) : null}
        </div>
      </header>
      <PageTabs label="Inbox" value={spec.id} onChange={(id) => setTab(id as InboxPageTabId)}
        items={tabs.map((entry) => ({ id: entry.id, label: entry.label, badge: <span className="st-page-tab-count">{counts[entry.id]}</span> }))} />
      <div className="st-inbox-panel" role="tabpanel" aria-label={spec.label}>
        {spec.id === "invitations" && invitations ? <StudioInboxInvitationsPanel view={invitations} />
          : history && attention ? <StudioInboxHistoryPanel tab={history} view={history === "settled" ? attention.settled : attention.archive} attention={attention} onOpen={onOpen} actionsFor={actionsFor} />
          : <SectionsPanel spec={spec} model={model} lead={spec.id === "needs-you" && invited > 0 ? invitations : null} attention={attention}
            onOpen={onOpen} actionsFor={actionsFor} detailFor={detailFor} onShowMore={onShowMore} />}
        {attention ? <p className="st-inbox-quiet st-inbox-footer">{inboxSettleFooter(attention.idleShelfDays)}</p> : null}
      </div>
    </div>
  );
}

// ── The registered tab surface (both hosts) ─────────────────────────────────────────────────────────────────────────

export const STUDIO_INBOX_PATH = "__inbox__";
export const STUDIO_INBOX_TITLE = "Inbox";

/** What a host hands the Inbox tab: the sidebar's own sources and how to open or act on a row. */
export interface StudioInboxHost {
  sources: SidebarSources;
  /** False until the host's sources have loaded (a reload): the Inbox and queues show loading, never a false all-clear. */
  ready?: boolean;
  onOpen: (item: InboxItem) => void;
  actionsFor?: (item: InboxItem) => readonly InboxAction[];
  /** Defaults to WS-3's registered "Next item that needs you" command. */
  onNextNeedingYou?: () => void;
  /** The live attention source (`useStudioAttention`); the shelf tabs and actions show only while it is live. */
  attention?: StudioAttention | null;
  /** The owner's idleShelfDays (sidebar config), for the settle copy. */
  idleShelfDays?: number;
  /** The host's toaster, for action toasts with Undo. */
  notify?: AttentionNotify;
  /** Every computer on the account, so the computer filter lists them even with nothing listed on them. */
  accountComputers?: readonly { id: string; label: string }[];
  /** The host's external-link opener (Open PR on a Review row); without it, no Open PR. */
  openExternal?: (url: string) => void;
  /** WS-4's shared Agents inbox for inline Approve (only while the Agents flag is on); without it, no Approve. */
  approvals?: InboxApprovalsAdapter | null;
  /** WS-1's logs and restart routes on a computer the host reaches; null for the rest (no Open logs or Restart there). */
  terminalOps?: (computerId: string) => InboxTerminalOps | null;
  /** Spec 2789 100.7: the host's `useStudioInboxInvitations` view (only while studio_v2_team_sharing is on, with an organization). */
  invitations?: StudioInboxInvitationsView | null;
}

/** Hosts provide it around their tab panels; registered surfaces only receive tab props. */
export const StudioInboxContext = createContext<StudioInboxHost | null>(null);

/** Runs WS-3's `studio.next-needing-you` command (the same rows, current item and toast as ⌘⇧A). */
export function runNextNeedingYouCommand(): void {
  studioCommands.get("studio.next-needing-you")?.run();
}

// The tab the next open asks for ("Archive N" opens Archive); the surface remounts its page on each request.
let tabRequest: { tab: InboxTabId; seq: number } = { tab: "needs-you", seq: 0 };
const tabRequestListeners = new Set<() => void>();
const subscribeTabRequest = (listener: () => void) => { tabRequestListeners.add(listener); return () => { tabRequestListeners.delete(listener); }; };
const readTabRequest = () => tabRequest;

/** The Inbox as a tab: the filter, Show more and shelf history live here; the model comes from the host's sidebar sources. */
export function StudioInboxSurface(_props: Partial<TabSurfaceProps>) {
  const host = useContext(StudioInboxContext);
  const [computerId, setComputerId] = useState<string | null>(null);
  const [limit, setLimit] = useState(INBOX_LIMIT);
  const request = useSyncExternalStore(subscribeTabRequest, readTabRequest, readTabRequest);
  // Keyed on the sources, not the host object: hosts may pass a fresh value each render.
  const sources = host?.sources;
  const idleShelfDays = host?.idleShelfDays ?? ATTENTION_IDLE_SETTLE_DEFAULT_DAYS;
  const accountComputers = host?.accountComputers;
  const model = useMemo(() => (sources ? buildInboxModel(sources, { computerId, limit, idleSettleDays: idleShelfDays, ...(accountComputers ? { accountComputers } : {}) }) : null),
    [sources, computerId, limit, idleShelfDays, accountComputers]);
  const live = host?.attention?.live ? host.attention : null;
  const history = useInboxHistory(live, sources ?? null);
  const notify = host?.notify;
  const attention = useMemo<InboxAttentionView | null>(() => (live ? {
    idleShelfDays,
    settled: history.settled,
    archive: history.archive,
    archivedTotal: live.counts?.archivedTotal ?? history.archive.items.length,
    onShowMore: history.showMore,
    onAction: (item, action) => { if (item.attentionRef) void runAttentionAction(live, item.attentionRef, action, notify); },
  } : null), [live, idleShelfDays, history, notify]);
  const rowActions = useInboxRowActions(host, model);
  if (!host || !model) {
    return <EmptyState icon={Inbox} title="Open Studio to see your Inbox" description="The Inbox collects what needs you across every computer in Studio." />;
  }
  if (host.ready === false) return <SectionLoading slow label="Loading Inbox" />;
  return (
    <>
      <StudioInbox key={request.seq} initialTab={request.tab} model={model} onOpen={host.onOpen} actionsFor={rowActions.actionsFor} detailFor={rowActions.detailFor} onNextNeedingYou={host.onNextNeedingYou ?? runNextNeedingYouCommand}
        onComputerChange={setComputerId} onShowMore={() => setLimit((current) => current + INBOX_LIMIT)} attention={attention} invitations={host.invitations ?? null} />
      {rowActions.panel}
    </>
  );
}

/** Registers the Inbox tab surface (`__inbox__`). Idempotent. */
export function registerStudioInboxSurface(): void {
  if (tabSurfaces.get(`builtin:${STUDIO_INBOX_PATH}`)) return;
  registerTabSurface({ id: `builtin:${STUDIO_INBOX_PATH}`, kind: "builtin", path: STUDIO_INBOX_PATH, title: STUDIO_INBOX_TITLE, icon: Inbox, component: StudioInboxSurface });
}

/** Opens (or focuses) the Inbox tab through the bound host, on `tab` when given (the sidebar's "Archive N" asks for Archive). */
export function openStudioInbox(tab?: InboxTabId): void {
  // Hosts also pass this as a click handler: only a known tab id is a request.
  if (typeof tab === "string" && INBOX_TABS.some((entry) => entry.id === tab)) {
    tabRequest = { tab, seq: tabRequest.seq + 1 };
    for (const listener of tabRequestListeners) listener();
  }
  studioHost.host.openTab({ kind: "builtin", computerId: "local", path: STUDIO_INBOX_PATH }, { title: STUDIO_INBOX_TITLE });
}

/** Whether a tab ref is the Inbox (the sidebar row's selected state). */
export function isStudioInboxRef(ref: StudioTabRef | null | undefined): boolean {
  return ref?.kind === "builtin" && ref.path === STUDIO_INBOX_PATH;
}
