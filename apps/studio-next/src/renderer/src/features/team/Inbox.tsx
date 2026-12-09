import { CheckCheck, CircleCheck, Mail, Server } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { ActivityInboxItem, InboxCounts } from "@matrix-os/contracts/agents-orchestration";
import type { ShellContext, SurfaceProps } from "@/platform/feature";
import { useClient } from "@/platform/client";
import { fixtureActive } from "@/platform/launch";
import { shellContext } from "@/platform/shell-context";
import { useComputers } from "@/platform/use-computers";
import { BrandLogo, Button, EmptyState, ErrorBanner, Icon, PageTabs, Pill, RabbitsIcon, SwarmIcon, GlyphIcon } from "@matrix-os/studio-ui";
import { FIGMA_INBOX } from "./fixtures";
import { inboxRow, inboxTabs, type InboxButton, type InboxRowView, type InboxTab } from "./model";
import { PageHeader } from "./parts";
import { teamApi } from "./store";

const POLL_MS = 15_000;

/** 34.4 Activity inbox (3147:89277): everything that needs you across agents, rabbits and computers. */
export function ActivityInbox(_: SurfaceProps) {
  return fixtureActive("figma") ? <FixtureInbox /> : <LiveInbox />;
}

function Frame({ tab, onTab, counts, onMarkAll, children }: {
  tab: InboxTab; onTab(next: InboxTab): void; counts: { byFilter: Record<InboxTab, number> } | null; onMarkAll(): void; children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader title="Activity inbox" subtitle="Agents, rabbits and computers in one place" />
      <div className="flex shrink-0 items-center border-b border-border-default pr-3 pl-5">
        <PageTabs<InboxTab> label="Show" value={tab} onChange={onTab} tabs={inboxTabs(counts)} />
        <span className="flex-1" />
        <Button variant="ghost" icon={CheckCheck} onClick={onMarkAll}>Mark all read</Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
    </div>
  );
}

function Lead({ lead }: { lead: InboxRowView["lead"] }) {
  if (lead === "github") return <BrandLogo brand="github" />;
  if (lead === "mail") return <Icon icon={Mail} size={14} className="text-text-muted" />;
  if (lead === "computer") return <Icon icon={Server} size={14} className="text-text-muted" />;
  return <GlyphIcon glyph={lead === "rabbit" ? RabbitsIcon : SwarmIcon} size={14} className="text-text-muted" />;
}

function Row({ row, busy, onAction }: { row: InboxRowView; busy: string | null; onAction(button: InboxButton): void }) {
  return (
    <article aria-label={row.title} className="flex flex-col gap-1.5 border-b border-border-default px-[14px] py-4">
      <div className="flex items-center gap-2">
        <Lead lead={row.lead} />
        <span className="type-small min-w-0 flex-1 truncate text-text-muted">{row.context}</span>
        {row.pill ? <Pill tone={row.pill.tone}>{row.pill.label}</Pill> : null}
      </div>
      <span className="type-body-medium text-text-primary">{row.title}</span>
      {row.preview ? <span className="type-small text-text-muted">{row.preview}</span> : null}
      {row.buttons.length ? (
        <div className="flex gap-1.5 pt-1.5">
          {row.buttons.map((button) => (
            <Button key={button.label} size="sm" variant={button.primary ? "primary" : "outline"} loading={busy === `${row.id}:${button.type}`} onClick={() => onAction(button)}>
              {button.label}
            </Button>
          ))}
        </div>
      ) : null}
    </article>
  );
}

function FixtureInbox() {
  const client = useClient();
  const [tab, setTab] = useState<InboxTab>("all");
  const [done, setDone] = useState<string[]>([]);
  const rows = FIGMA_INBOX.rows.filter((row) => !done.includes(row.id)).filter((row) => tab === "all" || (tab === "computers" ? row.lead === "computer" : tab === "agents" ? row.lead === "agent" : row.lead !== "agent" && row.lead !== "computer"));
  return (
    <Frame tab={tab} onTab={setTab} counts={{ byFilter: FIGMA_INBOX.counts }} onMarkAll={() => shellContext(client).notify({ tone: "success", title: "All caught up", body: "DESIGN FIXTURE: nothing was sent." })}>
      {rows.map((row) => (
        <Row key={row.id} row={row} busy={null} onAction={(button) => {
          if (button.type !== "open") setDone((current) => [...current, row.id]);
          shellContext(client).notify({ tone: "info", title: button.label, body: "DESIGN FIXTURE: nothing was sent." });
        }} />
      ))}
      {rows.length === 0 ? <CaughtUp /> : null}
    </Frame>
  );
}

function CaughtUp() {
  return (
    <div className="flex justify-center pt-[18vh]">
      <EmptyState icon={CircleCheck} title="You're all caught up" description="Agents, rabbits and computers will show up here when they need you." />
    </div>
  );
}

function LiveInbox() {
  const client = useClient();
  const { computers } = useComputers();
  const [tab, setTab] = useState<InboxTab>("all");
  const [items, setItems] = useState<ActivityInboxItem[] | null>(null);
  const [counts, setCounts] = useState<InboxCounts | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await client.agents.inbox.list({ filter: tab, limit: 50 });
      setItems(result.items.filter((item) => item.state === "open"));
      setCounts(result.counts);
      setProblem(null);
    } catch (error: unknown) {
      console.warn("[team] inbox list failed", error instanceof Error ? error.name : "UnknownError");
      setProblem("Couldn't load your inbox. Try again.");
    }
  }, [client, tab]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  const label = (id: string) => computers.find((computer) => computer.slot === id)?.label;
  const ctx = () => shellContext(client);

  const act = async (item: ActivityInboxItem, button: InboxButton) => {
    const key = `${item.id}:${button.type}`;
    setBusy(key);
    try {
      await runInboxAction(ctx(), item, button);
      await load();
    } catch (error: unknown) {
      console.warn("[team] inbox action failed", button.type, error instanceof Error ? error.name : "UnknownError");
      ctx().notify({ tone: "error", title: `Couldn't ${button.label.toLowerCase()}`, body: "It may have changed. Refreshed the list." });
      await load();
    } finally {
      setBusy(null);
    }
  };

  const markAll = async () => {
    if (!counts) return;
    try {
      await teamApi().markInboxRead(counts.seq);
      ctx().notify({ tone: "success", title: "Marked all read" });
      await load();
    } catch (error: unknown) {
      console.warn("[team] mark all read failed", error instanceof Error ? error.name : "UnknownError");
      ctx().notify({ tone: "error", title: "Couldn't mark all read" });
    }
  };

  return (
    <Frame tab={tab} onTab={setTab} counts={counts} onMarkAll={() => void markAll()}>
      {problem ? <ErrorBanner className="m-4" message={problem} action={<Button size="sm" variant="ghost" onClick={() => void load()}>Retry</Button>} /> : null}
      {(items ?? []).map((item) => (
        <Row key={item.id} row={inboxRow(item, label)} busy={busy} onAction={(button) => void act(item, button)} />
      ))}
      {items && items.length === 0 && !problem ? <CaughtUp /> : null}
    </Frame>
  );
}

/** One inbox action. Decisions go to the gateway; Open/Reply jump to where the item lives. */
async function runInboxAction(ctx: ShellContext, item: ActivityInboxItem, button: InboxButton): Promise<void> {
  const { client } = ctx;
  switch (button.type) {
    case "approve":
    case "deny":
      if (item.target.kind === "approval") {
        await client.agents.activity.decide({ approvalId: item.target.approvalId, decision: button.type === "approve" ? "allow_once" : "deny" });
        return;
      }
      if (button.type === "deny") {
        await client.agents.inbox.act({ itemId: item.id, action: { type: "dismiss", baseRevision: item.revision } });
        return;
      }
      openTarget(ctx, item);
      return;
    case "dismiss":
      await client.agents.inbox.act({ itemId: item.id, action: { type: "dismiss", baseRevision: item.revision } });
      ctx.notify({ tone: "info", title: "Dismissed", action: { label: "Undo", run: () => void client.agents.inbox.act({ itemId: item.id, action: { type: "reopen", baseRevision: item.revision + 1 } }) } });
      return;
    case "snooze":
      await client.agents.inbox.act({ itemId: item.id, action: { type: "snooze", baseRevision: item.revision, hours: 24 } });
      return;
    case "nudge":
    case "interrupt":
      await client.agents.inbox.act({ itemId: item.id, action: { type: button.type, baseRevision: item.revision } });
      return;
    default:
      openTarget(ctx, item);
  }
}

function openTarget(ctx: ShellContext, item: ActivityInboxItem): void {
  const computer = item.computerId ?? ctx.computers[0]?.slot ?? null;
  const target = item.target;
  if (target.kind === "terminal" || target.kind === "approval") {
    ctx.openTab({ kind: "terminal", title: target.tabId, computer, params: { workspaceId: target.workspaceId, tabId: target.tabId } });
  } else if (target.kind === "chat") {
    ctx.openTab({ kind: "chat", title: item.title, computer: null, params: { chatId: target.chatId } });
  } else if (target.kind === "rabbit") {
    ctx.setRail("rabbits");
  } else if (target.kind === "computer") {
    ctx.setRail("studio");
  } else {
    ctx.notify({ tone: "info", title: "Nothing to open", body: "This item has no place to jump to." });
  }
}

