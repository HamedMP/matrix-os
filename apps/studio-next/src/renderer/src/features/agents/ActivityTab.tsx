import { CheckCheck, CircleAlert, Clock, Server, TriangleAlert, WifiOff } from "lucide-react";
import { useMemo, useState } from "react";
import { isMatrixClientError, clientErrorMessage } from "@matrix-os/client";
import type { ShellContext } from "@/platform/feature";
import { useClient } from "@/platform/client";
import { shellContext } from "@/platform/shell-context";
import { useComputers } from "@/platform/use-computers";
import { Button, Dot, FilterChip, Icon, InboxRow, InfoTip, Mascot3D, StatusGlyph } from "@matrix-os/studio-ui";
import { cardFor, chipCounts, chipLabel, findCycle, matchesChip, partialSummary, short, type ActivityChip, type ComputerReach } from "./activity-model";
import { agentsFixture, type ActivityEntry, type AgentsActivity } from "./data";
import { FIXTURE_SPACE } from "./fixtures";
import { DeadlockDetail, GenericDetail, StalledDetail } from "./details";

const CHIPS: ActivityChip[] = ["all", "questions", "permissions", "stalled", "deadlock"];

/** Agents › Activity (90.x, 3c.3/3c.4): filters, the inbox list on the left, the selected item's inspector on the right. */
export function ActivityTab({ activity, computer }: { activity: AgentsActivity; computer: string }) {
  const client = useClient();
  const { computers } = useComputers();
  const entries = activity.entries.filter((entry) => computer === "all" || entry.slot === computer);
  const counts = chipCounts(entries.map((entry) => entry.item));
  const firstChip = (["deadlock", "stalled", "permissions", "questions"] as const).find((chip) => counts[chip] > 0) ?? "all";
  const [chosenChip, setChip] = useState<ActivityChip | null>(null);
  const chip = chosenChip ?? firstChip;
  const visible = entries.filter((entry) => matchesChip(entry.item, chip));
  const [chosen, setChosen] = useState<string | null>(null);
  const selected = visible.find((entry) => entry.item.id === chosen) ?? visible.find((entry) => counts.all === 0 || chipCounts([entry.item]).all > 0) ?? null;
  const [busy, setBusy] = useState<string | null>(null);
  const partial = partialSummary(activity.reach);
  const label = (slot: string) => computers.find((candidate) => candidate.slot === slot)?.label ?? activity.reach.find((reach) => reach.slot === slot)?.label ?? slot;
  const cycle = useMemo(() => findCycle(activity.edges), [activity.edges]);
  const ctx = () => shellContext(client);

  const act = async (entry: ActivityEntry, type: string, labelText: string) => {
    setBusy(`${entry.item.id}:${type}`);
    try {
      await runAction(ctx(), entry, type);
      await activity.reload();
    } catch (error: unknown) {
      console.warn("[agents] activity action failed", type, error instanceof Error ? error.name : "UnknownError");
      ctx().notify({ tone: "error", title: `Couldn't ${labelText.toLowerCase()}`, body: errorCopy(error) });
      await activity.reload();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div role="toolbar" aria-label="Filter activity" className="mt-4 flex shrink-0 gap-2">
        {CHIPS.map((value) => (
          <FilterChip key={value} label={chipLabel(value, counts[value], value === chip)} selected={value === chip} onClick={() => { setChip(value); setChosen(null); }} />
        ))}
      </div>
      {partial ? <PartialBanner title={partial.title} detail={partial.detail} onRetry={() => void activity.reload()} /> : null}
      {visible.length === 0 ? (
        activity.status === "loading" ? <div className="flex-1" /> : partial ? (
          <PartialEmpty reach={activity.reach} title={partial.title} missing={partial.missing} onRetry={() => void activity.reload()} onComputers={() => ctx().setRail("studio")} />
        ) : <CaughtUp />
      ) : (
        <div className="mt-4 flex min-h-0 flex-1 gap-5 overflow-hidden pb-6">
          <div role="list" aria-label="Activity" className="flex w-[520px] shrink-0 flex-col gap-3 overflow-y-auto">
            {visible.map((entry) => {
              const card = cardFor(entry.item, label(entry.slot), new Date(), agentsFixture() === "figma" ? FIXTURE_SPACE : null);
              const isSelected = selected?.item.id === entry.item.id;
              const info = card.tone === "info";
              return (
                <div role="listitem" key={entry.item.id}>
                  <InboxRow
                    lead={info && entry.item.source === "watchdog" ? undefined : <Icon icon={card.tone === "deadlock" ? TriangleAlert : card.tone === "stalled" ? Clock : entry.item.sourceRef === "wait:prevented" ? CircleAlert : Server} size={16}
                      className={entry.item.sourceRef === "wait:prevented" ? "text-status-needs-you" : undefined} />}
                    context={info && entry.item.source === "watchdog"
                      ? <span className="flex items-center gap-2"><StatusGlyph status="needs-you" /><span className="type-body-medium text-text-primary">{entry.item.title}</span>{card.context.split(" · ").slice(1).join(" · ")}</span>
                      : info ? <span className="type-body-medium text-text-primary">{entry.item.title}</span> : card.context}
                    pill={info ? { label: entry.item.sourceRef === "wait:prevented" ? "Prevented" : `Stale · ${Math.max(1, Math.round((Date.now() - new Date(entry.item.createdAt).getTime()) / 60_000))}m`, tone: entry.item.sourceRef === "wait:prevented" ? "neutral" : "needs-you" } : card.pill}
                    {...(info ? { label: entry.item.title } : { title: card.title })}
                    line={info ? <span className="flex items-center gap-1.5">{card.line}<InfoTip label="About this note">{entry.item.sourceRef === "wait:prevented" ? "Matrix refused this wait because it would close a cycle. Nothing was locked." : "The watchdog marks an agent stale after 10 minutes without screen output."}</InfoTip></span> : card.line}
                    selected={isSelected && !info}
                    tone={card.tone === "deadlock" ? "failed" : card.tone === "info" ? "info" : "needs-you"}
                    onSelect={info ? undefined : () => setChosen(entry.item.id)}
                    className={info ? "py-4" : undefined}
                    actions={info ? undefined : <RowActions entry={entry} cycleWaiter={card.tone === "deadlock" ? cycle?.[1]?.waiter.name ?? null : null} cycleStop={card.tone === "deadlock" ? cycle?.[0]?.waiter.name ?? null : null} busy={busy} onAct={act} onShow={() => setChosen(entry.item.id)} />}
                  />
                </div>
              );
            })}
          </div>
          <div className="min-w-0 flex-1 overflow-y-auto">
            {selected ? (
              selected.item.kind === "deadlock" ? <DeadlockDetail entry={selected} edges={activity.edges} cycle={cycle} computerLabel={label} busy={busy} onAct={act} />
                : selected.item.kind === "stalled" ? <StalledDetail entry={selected} computerLabel={label(selected.slot)} edges={activity.edges} busy={busy} onAct={act} />
                  : <GenericDetail entry={selected} computerLabel={label(selected.slot)} busy={busy} onAct={act} />
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}

function RowActions({ entry, cycleWaiter, cycleStop, busy, onAct, onShow }: {
  entry: ActivityEntry; cycleWaiter: string | null; cycleStop: string | null; busy: string | null;
  onAct(entry: ActivityEntry, type: string, label: string): void; onShow(): void;
}) {
  const loading = (type: string) => busy === `${entry.item.id}:${type}`;
  if (entry.item.kind === "deadlock") {
    return (
      <>
        <Button size="sm" variant="primary" loading={loading("cancel_wait")} onClick={() => onAct(entry, "cancel_wait", `Cancel ${cycleWaiter ?? "the"}'s wait`)}>{`Cancel ${short(cycleWaiter)}'s wait`}</Button>
        <Button size="sm" loading={loading("stop")} onClick={() => onAct(entry, "stop", `Stop ${cycleStop ?? "agent"}`)}>{`Stop ${cycleStop ?? "agent"}`}</Button>
        <Button size="sm" variant="ghost" onClick={onShow}>Show cycle</Button>
      </>
    );
  }
  return (
    <>
      {entry.item.actions.map((action, index) => (
        <Button key={action.type} size="sm" variant={index === 0 ? "primary" : index === 1 ? "secondary" : "ghost"} loading={loading(action.type)} onClick={() => onAct(entry, action.type, action.label)}>{action.label}</Button>
      ))}
    </>
  );
}

function errorCopy(error: unknown): string {
  if (!isMatrixClientError(error)) return clientErrorMessage("unavailable");
  if (error.code === "denied" || error.code === "unauthorized") return "Do this from the agent's pane for now.";
  if (error.code === "conflict" || error.code === "not_found") return "It changed. The list is fresh now.";
  return clientErrorMessage(error.code);
}

/** One Activity action. Inbox decisions go to the computer the item came from. */
export async function runAction(ctx: ShellContext, entry: ActivityEntry, type: string): Promise<void> {
  const remote = ctx.client.computer(entry.slot);
  const item = entry.item;
  switch (type) {
    case "nudge":
    case "interrupt":
      await remote.agents.inbox.act({ itemId: item.id, action: { type, baseRevision: item.revision } });
      ctx.notify({ tone: "success", title: type === "nudge" ? "Nudged" : "Interrupted", body: type === "nudge" ? "Asked the agent for its status." : "Sent Ctrl-C to the agent." });
      return;
    case "dismiss":
      await remote.agents.inbox.act({ itemId: item.id, action: { type: "dismiss", baseRevision: item.revision } });
      return;
    case "approve":
    case "deny":
      if (item.target.kind === "approval") {
        await remote.agents.activity.decide({ approvalId: item.target.approvalId, decision: type === "approve" ? "allow_once" : "deny" });
        return;
      }
      openTarget(ctx, entry);
      return;
    case "stop": {
      const nodeId = item.target.kind === "node" ? item.target.nodeId : null;
      if (!nodeId) throw new Error("no node to stop");
      await remote.agents.nodes.stop({ nodeId });
      ctx.notify({ tone: "success", title: "Stopped", body: "The cycle breaks when its wait lease ends." });
      return;
    }
    case "cancel_wait":
      ctx.notify({ id: "agents-cancel-wait", tone: "info", title: "Cancelling a wait isn't here yet", body: "Stop one agent for now; the wait-cancel route is missing." });
      return;
    default:
      openTarget(ctx, entry);
  }
}

export function openTarget(ctx: ShellContext, entry: ActivityEntry): void {
  const target = entry.item.target;
  if (target.kind === "terminal" || target.kind === "approval") {
    ctx.setRail("studio");
    ctx.openTab({ kind: "terminal", title: target.tabId, computer: entry.slot, params: { workspaceId: target.workspaceId, tabId: target.tabId } });
  } else if (target.kind === "chat") {
    ctx.setRail("studio");
    ctx.openTab({ kind: "chat", title: entry.item.title, computer: null, params: { chatId: target.chatId } });
  } else if (target.kind === "rabbit") {
    ctx.setRail("rabbits");
  } else {
    ctx.notify({ tone: "info", title: "Nothing to open", body: "This item has no pane to jump to." });
  }
}

function CaughtUp() {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 pb-24 text-center">
      <Icon icon={CheckCheck} size={18} className="text-text-primary" />
      <span className="type-body-medium text-text-primary">You're all caught up</span>
      <span className="type-small max-w-[200px] text-text-muted">Approvals, finished runs, and rabbit updates appear here.</span>
    </div>
  );
}

function PartialBanner({ title, detail, onRetry }: { title: string; detail: string; onRetry(): void }) {
  return (
    <div role="status" className="mt-4 flex h-[46px] shrink-0 items-center gap-2.5 rounded-lg border border-status-needs-you bg-tint-needs-you pr-3 pl-3.5">
      <Icon icon={WifiOff} size={16} className="text-tint-text-needs-you" />
      <span className="type-body-medium text-tint-text-needs-you">{title} · {detail}</span>
      <InfoTip label="About unreachable computers">Activity is read from every computer. One that doesn't answer in 10 seconds is listed here instead of hiding its items.</InfoTip>
      <span className="flex-1" />
      <Button size="sm" variant="secondary" onClick={onRetry}>Retry</Button>
    </div>
  );
}

function PartialEmpty({ reach, title, missing, onRetry, onComputers }: { reach: readonly ComputerReach[]; title: string; missing: readonly ComputerReach[]; onRetry(): void; onComputers(): void }) {
  const first = missing[0];
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 pb-10 text-center">
      <Mascot3D name="rabbit-paused" size={80} />
      <h2 className="type-title m-0 text-text-primary">{title}</h2>
      <span className="type-body text-text-muted">{first ? `${first.label} didn't answer (10s timeout).` : ""}</span>
      <div className="flex gap-2.5 pt-1">
        <Button size="sm" variant="primary" onClick={onRetry}>{first ? `Retry ${first.label}` : "Retry"}</Button>
        <Button size="sm" variant="outline" onClick={onComputers}>Open computers</Button>
      </div>
      <div className="flex flex-wrap justify-center gap-3 pt-2">
        {reach.map((computer) => (
          <div key={computer.slot} className={computer.state === "ok" ? "flex items-center gap-3 rounded-lg border border-border-default px-4 py-3 text-left" : "flex items-center gap-3 rounded-lg border border-status-needs-you bg-tint-needs-you px-4 py-3 text-left"}>
            {computer.state === "ok" ? <Dot tone="done" /> : <span aria-hidden className="size-1.5 rounded-full border border-status-idle" />}
            <span className="flex flex-col">
              <span className="type-small-medium text-text-primary">{computer.label}</span>
              <span className={computer.state === "ok" ? "type-small text-text-muted" : "type-small text-tint-text-needs-you"}>
                {computer.state === "ok" ? `${computer.open} open · ${computer.ms ?? "–"} ms` : "Unreachable"}
              </span>
            </span>
            {computer.state === "unreachable" ? <Button size="sm" variant="ghost" onClick={onRetry}>Retry</Button> : null}
          </div>
        ))}
      </div>
    </div>
  );
}

