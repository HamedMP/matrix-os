import { createContext, useContext, useMemo, useState } from "react";
import { Archive, Check, ChevronDown, Clock, GitPullRequest, Inbox, Layers, type LucideIcon } from "lucide-react";
import type { StudioTabRef } from "@matrix-os/contracts/studio";
import { Button } from "../../Button.js";
import { isAgentLogoKind } from "../../agent-logo-kind.js";
import { STUDIO_KIND_ICONS, STUDIO_STATUS_ICONS } from "../icon-map.js";
import { Kbd } from "../primitives/Kbd.js";
import { PageTabs } from "../primitives/PageTab.js";
import { platformShortcut } from "../model/shortcuts.js";
import { buildInboxModel, INBOX_LIMIT, INBOX_TABS, type InboxItem, type InboxModel, type InboxSection, type InboxSectionId, type InboxTabId } from "../model/inbox-model.js";
import type { SidebarSources } from "../model/sidebar-model.js";
import { registerTabSurface, studioCommands, tabSurfaces, type TabSurfaceProps } from "../registry/registries.js";
import { studioHost } from "../registry/studio-host.js";
import { EmptyState } from "./EmptyState.js";
import { Menu, type MenuSection } from "./Menu.js";
import { PaneAgentMark } from "./StudioPaneHeader.js";
import { NEXT_NEEDING_YOU_SHORTCUT, NOTHING_NEEDS_YOU_MESSAGE } from "./use-next-needing-you-command.js";

/**
 * Sidebar slice 1c (Figma 97.9 `3620:2` Home · Inbox): the cross-computer Inbox page. Self-contained: hosts hand it a
 * model (or, through the registered tab surface, their sidebar sources) and row actions; it renders the header, the
 * page tabs, the sections and the empty states with Studio primitives.
 */

/** A row action a host supplies ("Approve", "Open logs"). `run` acts on the row it was built for. */
export interface InboxAction { id: string; label: string; icon?: LucideIcon; primary?: boolean; run: () => void }

export interface StudioInboxProps {
  model: InboxModel;
  /** The default action (Open) and a title click. */
  onOpen: (item: InboxItem) => void;
  /** Host actions for a row; when it returns none, the row offers Open. */
  actionsFor?: (item: InboxItem) => readonly InboxAction[];
  onNextNeedingYou?: () => void;
  /** The computer filter (shown at 2+ computers); null is All computers. */
  onComputerChange?: (computerId: string | null) => void;
  /** A capped section's "Show N more". */
  onShowMore?: () => void;
  /** Initial tab (the whole inbox by default). */
  initialTab?: InboxTabId;
}

const SECTION_ICONS: Record<InboxSectionId, LucideIcon> = {
  "needs-you": STUDIO_STATUS_ICONS["needs-you"], review: GitPullRequest, snoozed: Clock, settled: Check,
};

const EMPTY: Record<InboxTabId, { icon: LucideIcon; title: string; description: string }> = {
  "needs-you": { icon: Inbox, title: NOTHING_NEEDS_YOU_MESSAGE, description: "Agents, terminals and chats waiting on you show here, from every computer." },
  review: { icon: GitPullRequest, title: "Nothing to review", description: "Work with an open pull request shows here until it merges." },
  snoozed: { icon: Clock, title: "Nothing snoozed", description: "Snoozed chats and agents wait here and come back at their wake time." },
  settled: { icon: Check, title: "Nothing settled today", description: "Done items settle when you open them, when their PR merges, or after 7 idle days." },
  archive: { icon: Archive, title: "Nothing archived here", description: "Archived chats and agents stay on their own pages. Archive is separate from Done and reversible." },
};

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** "3 need you · 1 to review · across 4 computers and 3 projects". */
export function inboxSubline(facts: InboxModel["facts"]): string {
  const where = [facts.computers > 0 ? plural(facts.computers, "computer") : "", facts.projects > 0 ? plural(facts.projects, "project") : ""].filter(Boolean).join(" and ");
  return [`${facts.needsYou} need you`, `${facts.review} to review`, where ? `across ${where}` : ""].filter(Boolean).join(" · ");
}

function ItemIcon({ item }: { item: InboxItem }) {
  const agent = item.agent === "claude-code" ? "claude" : item.agent;
  if (agent && isAgentLogoKind(agent)) return <span className="st-inbox-item-icon"><PaneAgentMark agent={agent} size={16} /></span>;
  const Icon = item.kind === "chat" ? STUDIO_KIND_ICONS.chat : item.kind === "agent" ? STUDIO_KIND_ICONS.bot : STUDIO_KIND_ICONS.terminal;
  return <span className="st-inbox-item-icon" aria-hidden><Icon strokeWidth={1.75} /></span>;
}

function InboxRow({ item, onOpen, actionsFor }: { item: InboxItem; onOpen: (item: InboxItem) => void; actionsFor?: StudioInboxProps["actionsFor"] }) {
  const hosted = actionsFor?.(item) ?? [];
  const actions: readonly InboxAction[] = hosted.length > 0 ? hosted : item.inert ? [] : [{ id: "open", label: "Open", run: () => onOpen(item) }];
  const sub = item.failed ? item.reason ?? "Failed" : [item.parent ? `↳ ${item.parent}` : "", item.project ?? ""].filter(Boolean).join(" · ");
  const name = [item.title, item.failed ? "failed" : "", item.computerChip ?? "", item.age ?? ""].filter(Boolean).join(", ");
  return (
    <li className="st-inbox-item" aria-label={name} data-failed={item.failed ? "true" : undefined}>
      <ItemIcon item={item} />
      <div className="st-inbox-item-body">
        {item.inert ? <span className="st-inbox-item-title">{item.title}</span>
          : <button type="button" className="st-inbox-item-title" onClick={() => onOpen(item)}>{item.title}</button>}
        {sub ? <span className="st-inbox-item-sub" data-tone={item.failed ? "failed" : undefined}>{sub}</span> : null}
      </div>
      {item.computerChip ? <span className="st-inbox-item-chip">{item.computerChip}</span> : null}
      {actions.length > 0 ? (
        <div className="st-inbox-item-actions">
          {actions.map((action) => (
            <Button key={action.id} tone="studio" size="sm" variant={action.primary ? "primary" : "outline"} onClick={action.run}>
              {action.icon ? <action.icon aria-hidden strokeWidth={1.75} /> : null}{action.label}
            </Button>
          ))}
        </div>
      ) : null}
      {item.age ? <span className="st-inbox-item-age" aria-hidden>{item.age}</span> : null}
    </li>
  );
}

function SectionBlock({ section, onOpen, actionsFor, onShowMore }: { section: InboxSection; onOpen: StudioInboxProps["onOpen"]; actionsFor: StudioInboxProps["actionsFor"]; onShowMore: StudioInboxProps["onShowMore"] }) {
  const Icon = SECTION_ICONS[section.id];
  const hidden = section.total - section.items.length;
  return (
    <section className="st-inbox-section" data-section={section.id} aria-labelledby={`st-inbox-${section.id}`}>
      <h2 className="st-inbox-section-header" id={`st-inbox-${section.id}`}>
        <Icon aria-hidden strokeWidth={1.75} />
        <span>{section.label}</span>
        <span className="st-inbox-section-count">{section.total}</span>
      </h2>
      <ul className="st-inbox-list">
        {section.items.map((item) => <InboxRow key={item.key} item={item} onOpen={onOpen} actionsFor={actionsFor} />)}
      </ul>
      {hidden > 0 && onShowMore ? (
        <Button tone="studio" variant="ghost" size="sm" className="st-inbox-more" onClick={onShowMore}>Show {hidden} more</Button>
      ) : null}
    </section>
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

export function StudioInbox({ model, onOpen, actionsFor, onNextNeedingYou, onComputerChange, onShowMore, initialTab = "needs-you" }: StudioInboxProps) {
  const [tab, setTab] = useState<InboxTabId>(initialTab);
  // ui-review: show only tabs with something real behind them. Needs you and Review always; Snoozed and Settled today
  // once they hold items; Archive waits for an archive action (owned by the chats/agents pages).
  const tabs = INBOX_TABS.filter((entry) => entry.id === "needs-you" || entry.id === "review" || (entry.id !== "archive" && model.counts[entry.id] > 0));
  const spec = tabs.find((entry) => entry.id === tab) ?? tabs[0]!;
  // A viewed tab that empties falls back to Needs you and stays there, even if the tab comes back later.
  if (spec.id !== tab) setTab(spec.id);
  const sections = spec.sections.map((id) => model.sections[id]).filter((section) => section.total > 0);
  const empty = EMPTY[spec.id];
  return (
    <div className="st-inbox">
      <nav className="st-inbox-crumbs" aria-label="Breadcrumb"><span>Home</span></nav>
      <header className="st-inbox-header">
        <span className="st-inbox-glyph" aria-hidden><Inbox strokeWidth={1.75} /></span>
        <div className="st-inbox-heading">
          <h1 className="st-inbox-title">Inbox</h1>
          <p className="st-inbox-subline">{inboxSubline(model.facts)}</p>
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
      <PageTabs label="Inbox" value={spec.id} onChange={(id) => setTab(id as InboxTabId)}
        items={tabs.map((entry) => ({ id: entry.id, label: entry.label, badge: <span className="st-page-tab-count">{model.counts[entry.id]}</span> }))} />
      <div className="st-inbox-panel" role="tabpanel" aria-label={spec.label}>
        {sections.length === 0 ? (
          <EmptyState icon={empty.icon} title={empty.title} description={empty.description} />
        ) : (
          // Titles carry prompt text and project names: keep them out of session replay.
          <div className="st-inbox-card ph-no-capture">
            {spec.id === "needs-you" && model.sections["needs-you"].total === 0 ? <p className="st-inbox-quiet">{NOTHING_NEEDS_YOU_MESSAGE}</p> : null}
            {sections.map((section) => <SectionBlock key={section.id} section={section} onOpen={onOpen} actionsFor={actionsFor} onShowMore={onShowMore} />)}
          </div>
        )}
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
  onOpen: (item: InboxItem) => void;
  actionsFor?: (item: InboxItem) => readonly InboxAction[];
  /** Defaults to WS-3's registered "Next item that needs you" command. */
  onNextNeedingYou?: () => void;
}

/** Hosts provide it around their tab panels; registered surfaces only receive tab props. */
export const StudioInboxContext = createContext<StudioInboxHost | null>(null);

/** Runs WS-3's `studio.next-needing-you` command (the same rows, current item and toast as ⌘⇧A). */
export function runNextNeedingYouCommand(): void {
  studioCommands.get("studio.next-needing-you")?.run();
}

/** The Inbox as a tab: the filter and Show more live here, the model comes from the host's sidebar sources. */
export function StudioInboxSurface(_props: Partial<TabSurfaceProps>) {
  const host = useContext(StudioInboxContext);
  const [computerId, setComputerId] = useState<string | null>(null);
  const [limit, setLimit] = useState(INBOX_LIMIT);
  // Keyed on the sources, not the host object: hosts may pass a fresh value each render.
  const sources = host?.sources;
  const model = useMemo(() => (sources ? buildInboxModel(sources, { computerId, limit }) : null), [sources, computerId, limit]);
  if (!host || !model) {
    return <EmptyState icon={Inbox} title="Open Studio to see your Inbox" description="The Inbox collects what needs you across every computer in Studio." />;
  }
  return (
    <StudioInbox model={model} onOpen={host.onOpen} actionsFor={host.actionsFor} onNextNeedingYou={host.onNextNeedingYou ?? runNextNeedingYouCommand}
      onComputerChange={setComputerId} onShowMore={() => setLimit((current) => current + INBOX_LIMIT)} />
  );
}

/** Registers the Inbox tab surface (`__inbox__`). Idempotent. */
export function registerStudioInboxSurface(): void {
  if (tabSurfaces.get(`builtin:${STUDIO_INBOX_PATH}`)) return;
  registerTabSurface({ id: `builtin:${STUDIO_INBOX_PATH}`, kind: "builtin", path: STUDIO_INBOX_PATH, title: STUDIO_INBOX_TITLE, icon: Inbox, component: StudioInboxSurface });
}

/** Opens (or focuses) the Inbox tab through the bound host. */
export function openStudioInbox(): void {
  studioHost.host.openTab({ kind: "builtin", computerId: "local", path: STUDIO_INBOX_PATH }, { title: STUDIO_INBOX_TITLE });
}

/** Whether a tab ref is the Inbox (the sidebar row's selected state). */
export function isStudioInboxRef(ref: StudioTabRef | null | undefined): boolean {
  return ref?.kind === "builtin" && ref.path === STUDIO_INBOX_PATH;
}
