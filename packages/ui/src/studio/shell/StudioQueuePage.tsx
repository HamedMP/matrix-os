import { useContext, useMemo, useState } from "react";
import { SectionLoading } from "../../studio-section/SectionStates.js";
import { GitPullRequest, Inbox, ListTodo, type LucideIcon } from "lucide-react";
import { ATTENTION_IDLE_SETTLE_DEFAULT_DAYS } from "@matrix-os/contracts/studio";
import { Button } from "../../Button.js";
import { STUDIO_STATUS_ICONS } from "../icon-map.js";
import { PageTabs } from "../primitives/PageTab.js";
import type { PillTone } from "../primitives/primitive-model.js";
import { INBOX_LIMIT, type InboxItem } from "../model/inbox-model.js";
import { buildQueueModel, isSidebarStatusShelf, type QueueModel } from "../model/queue-model.js";
import type { SidebarStatusShelf } from "../model/sidebar-shelves.js";
import type { TabSurfaceProps } from "../registry/registries.js";
import { runAttentionAction } from "./attention-actions.js";
import { EmptyState } from "./EmptyState.js";
import { useInboxHistory } from "./inbox-history.js";
import { useInboxItemActions } from "./inbox-row-actions.js";
import { ScopeCrumbs, ScopeHeader } from "./ScopePageChrome.js";
import { scopePageToken, STUDIO_QUEUE_PAGE_PATH } from "./scope-page-open.js";
import { StudioInboxContext, StudioInboxHistoryPanel, StudioInboxRow, type InboxAttentionView, type StudioInboxProps } from "./StudioInbox.js";
import { NOTHING_NEEDS_YOU_MESSAGE } from "./use-next-needing-you-command.js";

/**
 * Figma 97.6 "Status lens · Needs you queue" (`3604:743`): a Status lens shelf across every computer, opened from the
 * shelf header's ↗ (`__queue__`, params.shelf). The Inbox scoped to one shelf: the same rows (as cards), chips and
 * per-row actions (Approve, Open logs, Restart, Reply, Open PR, Open), from the host's StudioInboxContext.
 */

export interface StudioQueuePageProps extends Pick<StudioInboxProps, "onOpen" | "actionsFor" | "detailFor"> {
  model: QueueModel;
  onSelectShelf: (shelf: SidebarStatusShelf) => void;
  /** Snooze and Archive on each card, while the attention source is live. */
  onAttention?: InboxAttentionView["onAction"];
  onShowMore?: () => void;
  resolved?: Pick<InboxAttentionView, "idleShelfDays" | "settled" | "onAction" | "onShowMore"> & { selected: boolean; onSelect(): void };
}

const COUNT_WORDS: Record<SidebarStatusShelf, string> = { "needs-you": "waiting on you", review: "to review", working: "working", idle: "idle", done: "done" };

/** "2 waiting on you · across 4 computers". */
function queueSubline(model: Pick<QueueModel, "shelf" | "total" | "computers">): string {
  const where = model.computers > 0 ? `across ${model.computers} ${model.computers === 1 ? "computer" : "computers"}` : "";
  return [`${model.total} ${COUNT_WORDS[model.shelf]}`, where].filter(Boolean).join(" · ");
}

const EMPTY: Record<SidebarStatusShelf, { icon: LucideIcon; title: string; description: string }> = {
  "needs-you": { icon: Inbox, title: NOTHING_NEEDS_YOU_MESSAGE, description: "Agents, terminals and chats waiting on you show here, from every computer." },
  review: { icon: GitPullRequest, title: "Nothing to review", description: "Work with an open pull request shows here until it merges." },
  working: { icon: STUDIO_STATUS_ICONS.working, title: "Nothing working", description: "Agents, terminals and chats that are running show here, from every computer." },
  idle: { icon: STUDIO_STATUS_ICONS.idle, title: "Nothing idle", description: "Open terminals and agents with nothing running show here." },
  done: { icon: STUDIO_STATUS_ICONS.done, title: "Nothing done yet", description: "Finished work shows here until it settles." },
};

/** A card's status pill per shelf (97.6: "Needs you"; a failed item reads "Failed" in red). */
const PILL_TONES: Record<SidebarStatusShelf, PillTone> = { "needs-you": "needs-you", review: "info", working: "working", idle: "neutral", done: "done" };
const FAILED_CARD = { pill: "Failed", tone: "failed" } as const;
const RESOLVED_LABEL = "Resolved today";

export function StudioQueuePage({ model, onSelectShelf, onOpen, actionsFor, detailFor, onAttention, onShowMore, resolved }: StudioQueuePageProps) {
  const empty = EMPTY[model.shelf];
  const hidden = model.total - model.items.length;
  const attention = onAttention ? { place: "waiting" as const, onAction: onAttention } : undefined;
  const card = { pill: model.label, tone: PILL_TONES[model.shelf] };
  const liveTabs = model.tabs.map((tab) => ({ id: tab.id, label: tab.label, badge: <span className="st-page-tab-count">{tab.count}</span> }));
  const tabs = resolved ? [...liveTabs.slice(0, 2), {
    id: "settled", label: RESOLVED_LABEL, badge: resolved.settled.complete ? <span className="st-page-tab-count">{resolved.settled.items.length}</span> : undefined,
  }, ...liveTabs.slice(2)] : liveTabs;
  const selected = resolved?.selected ? "settled" : model.shelf;
  const label = resolved?.selected ? RESOLVED_LABEL : model.label;
  return (
    <div className="st-scope-page st-queue-page">
      <ScopeCrumbs trail={["Home", "Status", label]} />
      <ScopeHeader lead={<span className="st-scope-shelf-dot" data-shelf={resolved?.selected ? "done" : model.shelf} aria-hidden />} title={label}
        subline={resolved?.selected ? "Across all computers" : queueSubline(model)} />
      <PageTabs label="Status" value={selected} items={tabs} onChange={(id) => {
        if (id === "settled") resolved?.onSelect();
        else if (isSidebarStatusShelf(id)) onSelectShelf(id);
      }} />
      <div className="st-inbox-panel" role="tabpanel" aria-label={label}>
        {resolved?.selected ? (
          <StudioInboxHistoryPanel tab="settled" label={RESOLVED_LABEL} view={resolved.settled} attention={resolved} onOpen={onOpen} />
        ) : model.items.length === 0 ? (
          <EmptyState icon={empty.icon} title={empty.title} description={empty.description} />
        ) : (
          // Titles carry prompt text and project names: keep them out of session replay.
          <div className="st-queue-list ph-no-capture">
            <ul className="st-inbox-list st-queue-cards" aria-label={model.label}>
              {model.items.map((item: InboxItem) => (
                <StudioInboxRow key={item.key} item={item} onOpen={onOpen} actionsFor={actionsFor} detailFor={detailFor} attention={attention}
                  card={item.failed ? FAILED_CARD : card} />
              ))}
            </ul>
            {hidden > 0 && onShowMore ? (
              <Button tone="studio" variant="ghost" size="sm" className="st-inbox-more" onClick={onShowMore}>Show {hidden} more</Button>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}

const NO_ITEMS: readonly InboxItem[] = [];

/** The `__queue__` tab: the shelf's queue from the host's Inbox sources, or where it lives when no Studio host is mounted. */
export function StudioQueuePageSurface({ tabRef }: Partial<TabSurfaceProps>) {
  const host = useContext(StudioInboxContext);
  const param = scopePageToken(tabRef, STUDIO_QUEUE_PAGE_PATH, "shelf");
  // An unknown or missing shelf opens Needs you (ui-review), never a "go to Studio" note inside Studio.
  const opened: SidebarStatusShelf = isSidebarStatusShelf(param) ? param : "needs-you";
  // A tab click picks another shelf; a new ref (Web reuses its one window per path) starts from the ref's shelf again.
  const [picked, setPicked] = useState<{ from: SidebarStatusShelf; shelf: SidebarStatusShelf; resolved?: boolean } | null>(null);
  const current = picked?.from === opened ? picked : null;
  const shelf = current?.shelf ?? opened;
  const [limit, setLimit] = useState(INBOX_LIMIT);
  const sources = host?.sources;
  const idleShelfDays = host?.idleShelfDays ?? ATTENTION_IDLE_SETTLE_DEFAULT_DAYS;
  const accountComputers = host?.accountComputers;
  const model = useMemo(() => (sources ? buildQueueModel(sources, { shelf, limit, idleSettleDays: idleShelfDays, ...(accountComputers ? { accountComputers } : {}) }) : null),
    [sources, shelf, limit, idleShelfDays, accountComputers]);
  const rowActions = useInboxItemActions(host, model?.items ?? NO_ITEMS);
  const live = host?.ready !== false && host?.attention?.live ? host.attention : null;
  const history = useInboxHistory(live, sources ?? null, false);
  const notify = host?.notify;
  const onAttention = useMemo<InboxAttentionView["onAction"] | undefined>(
    () => (live ? (item, action) => { if (item.attentionRef) void runAttentionAction(live, item.attentionRef, action, notify); } : undefined),
    [live, notify],
  );
  if (!host || !model) {
    return <EmptyState icon={ListTodo} title="Open this queue in Studio" description="Status queues show in Studio, beside the sidebar's Status lens." />;
  }
  if (host.ready === false) return <SectionLoading slow label="Loading queue" />;
  return (
    <>
      <StudioQueuePage model={model} onSelectShelf={(next) => setPicked({ from: opened, shelf: next })} onOpen={host.onOpen} actionsFor={rowActions.actionsFor}
        detailFor={rowActions.detailFor} onAttention={onAttention} onShowMore={() => setLimit((current) => current + INBOX_LIMIT)}
        resolved={onAttention ? { idleShelfDays, settled: history.settled, onAction: onAttention, onShowMore: history.showMore,
          selected: current?.resolved === true, onSelect: () => setPicked({ from: opened, shelf, resolved: true }) } : undefined} />
      {rowActions.panel}
    </>
  );
}
