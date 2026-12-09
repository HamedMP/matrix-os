import { Plus } from "lucide-react";
import { useMemo } from "react";
import { useClient } from "@/platform/client";
import { shellContext } from "@/platform/shell-context";
import { useComputers } from "@/platform/use-computers";
import { AgentMark, Button, EmptyState, StatusGlyph, SwarmIcon, TerminalCard } from "@matrix-os/studio-ui";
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

  return (
    <div className="-mx-7 min-h-0 flex-1 overflow-y-auto px-7 pt-5 pb-10">
      {groups.map((group) => (
        <section key={group.id} aria-label={group.label} className="mb-6">
          <h2 className="m-0 mb-2.5 flex h-5 items-center gap-2">
            {group.status ? <StatusGlyph status={group.status} /> : null}
            <span className="type-body-medium text-text-primary">{group.label}</span>
            <span className="type-body text-text-faint">{group.cards.length}</span>
          </h2>
          <div className="grid grid-cols-[repeat(auto-fill,248px)] gap-3">
            {group.cards.map((card) => (
              <TerminalCard
                key={card.id}
                title={card.title}
                status={card.status}
                meta={card.meta}
                mark={<AgentMark agent={card.harness} />}
                where={card.where}
                {...(card.lastLine ? { lastLine: card.lastLine } : {})}
                onSelect={() => openAgentTerminal(client, card)}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
