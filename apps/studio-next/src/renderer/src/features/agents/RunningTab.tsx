import { ArrowUp, Plus, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useClient } from "@/platform/client";
import { shellContext } from "@/platform/shell-context";
import { useComputers } from "@/platform/use-computers";
import { AgentMark, Button, Checkbox, cx, EmptyState, IconButton, Input, Pill, StatusGlyph, SwarmIcon, TerminalCard } from "@matrix-os/studio-ui";
import { BROADCAST_TEXT_MAX, broadcastNotice, broadcastTargets, canBroadcast } from "./broadcast";
import type { AgentsActivity } from "./data";
import { agentsFixture } from "./data";
import { FIXTURE_LABELS } from "./running-fixtures";
import { cardOf, groupCards, visibleOnRunning, type RunningCard, type GroupBy } from "./running-model";
import { useAgentsView } from "./store";

/** Opens the agent's terminal tab, the same tab shape the terminals feature opens (kind "terminal"). */
export function openAgentTerminal(client: ReturnType<typeof useClient>, card: Pick<RunningCard, "slot" | "workspaceId" | "tabId" | "title">): void {
  shellContext(client).openTab({
    id: `terminal-${card.tabId}`,
    kind: "terminal",
    title: card.title,
    computer: card.slot,
    params: { workspaceId: card.workspaceId, tabId: card.tabId },
  });
  shellContext(client).setRail("studio");
}

/** Agents › Running (3c.1 `3039:4549`, Dark 4.3 `3064:23613`): every agent on every computer, grouped. */
export function RunningTab({ activity, groupBy, computer }: { activity: AgentsActivity; groupBy: GroupBy; computer: string }) {
  const client = useClient();
  const { computers } = useComputers();
  const openNewAgent = useAgentsView((state) => state.openNewAgent);
  const selecting = useAgentsView((state) => state.selecting);
  const selected = useAgentsView((state) => state.selected);
  const toggle = useAgentsView((state) => state.toggle);
  const labelOf = (slot: string) => computers.find((candidate) => candidate.slot === slot)?.label
    ?? (agentsFixture() ? FIXTURE_LABELS[slot] : undefined) ?? (slot === "primary" ? "Main computer" : slot);
  const groups = useMemo(() => {
    const now = new Date();
    const cards = activity.nodes
      .filter((entry) => (computer === "all" || entry.slot === computer) && visibleOnRunning(entry.node, now))
      .map((entry) => cardOf(entry, labelOf(entry.slot), now));
    return groupCards(cards, groupBy, labelOf);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- labelOf reads `computers`.
  }, [activity.nodes, computer, groupBy, computers]);

  if (groups.length === 0) {
    if (activity.status === "loading") return <div className="flex-1" />;
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center pb-16">
        <EmptyState icon={SwarmIcon} title="No agents running" description="Start one on any computer."
          actions={<Button variant="primary" icon={Plus} onClick={() => openNewAgent(computer === "all" ? null : computer)}>New agent</Button>} />
      </div>
    );
  }

  const cards = groups.flatMap((group) => group.cards);
  return (
    <>
      <div className={cx("-mx-7 min-h-0 flex-1 overflow-y-auto px-7 pt-5", selecting ? "pb-28" : "pb-10")}>
        {groups.map((group) => (
          <section key={group.id} aria-label={group.label} className="mb-6">
            <h2 className="m-0 mb-2.5 flex h-5 items-center gap-2">
              {group.status ? <StatusGlyph status={group.status} /> : null}
              <span className="type-body-medium text-text-primary">{group.label}</span>
              <span className="type-body text-text-faint">{group.cards.length}</span>
            </h2>
            <div className={cx("grid gap-3", selecting ? "grid-cols-[repeat(auto-fill,270px)]" : "grid-cols-[repeat(auto-fill,248px)]")}>
              {group.cards.map((card) => {
                const pickable = selecting && canBroadcast(card);
                const tile = (
                  <TerminalCard
                    key={card.id}
                    title={card.title}
                    status={card.status}
                    meta={card.meta}
                    mark={<AgentMark agent={card.harness} />}
                    where={card.where}
                    {...(card.lastLine ? { lastLine: card.lastLine } : {})}
                    onSelect={pickable ? () => toggle(card.id) : selecting ? undefined : () => openAgentTerminal(client, card)}
                  />
                );
                if (!selecting) return tile;
                // 3c.6: picked agents carry a checkbox to the card's left; the others keep their place.
                return (
                  <div key={card.id} className="flex items-start gap-1.5">
                    {pickable
                      ? <span className="pt-1.5"><Checkbox checked={selected.includes(card.id)} onChange={() => toggle(card.id)} label={`Send to ${card.title}`} /></span>
                      : null}
                    <div className="w-[248px] shrink-0">{tile}</div>
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      </div>
      {selecting ? <BroadcastBar cards={cards} /> : null}
    </>
  );
}

/** 3c.6 `3096:50432`: one message to every selected agent, on each agent's own computer. */
function BroadcastBar({ cards }: { cards: readonly RunningCard[] }) {
  const client = useClient();
  const selected = useAgentsView((state) => state.selected);
  const setSelecting = useAgentsView((state) => state.setSelecting);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const targets = broadcastTargets(cards, selected);
  const ready = targets.length > 0 && text.trim().length > 0 && !sending;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setSelecting(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setSelecting]);

  const send = async () => {
    if (!ready) return;
    const ctx = shellContext(client);
    if (agentsFixture()) { ctx.notify({ tone: "info", title: "Design fixture", body: "Sending runs on a real session." }); return; }
    setSending(true);
    const body = text.trim().slice(0, BROADCAST_TEXT_MAX);
    const results = await Promise.allSettled(targets.map((target) => client.computer(target.slot).agents.nodes.send({ nodeId: target.nodeId, text: body })));
    const failed = results.filter((result) => result.status === "rejected");
    for (const result of failed) console.warn("[agents] broadcast send failed", result.reason instanceof Error ? result.reason.name : "UnknownError");
    ctx.notify(broadcastNotice(targets.length, failed.length));
    setSending(false);
    if (!failed.length) { setText(""); setSelecting(false); }
  };

  return (
    <div role="group" aria-label="Send to several agents" className="absolute inset-x-0 bottom-6 z-10 flex justify-center px-7">
      <div className="flex h-[50px] w-[760px] max-w-full items-center gap-2.5 rounded-xl border border-border-default bg-surface-raised pr-2 pl-3 shadow-[var(--shadow-float)]">
        <Pill tone="info" className="shrink-0">{`${targets.length} selected`}</Pill>
        <Input aria-label="Message for the selected agents" placeholder={targets.length ? "Message for every selected agent" : "Pick the agents to message"}
          value={text} maxLength={BROADCAST_TEXT_MAX} onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void send(); } }}
          className="min-w-0 flex-1 border-transparent bg-transparent shadow-none" />
        <Button size="sm" variant="primary" icon={ArrowUp} disabled={!ready} loading={sending} onClick={() => void send()}>{`Send to ${targets.length}`}</Button>
        <IconButton icon={X} label="Stop selecting" onClick={() => setSelecting(false)} />
      </div>
    </div>
  );
}
