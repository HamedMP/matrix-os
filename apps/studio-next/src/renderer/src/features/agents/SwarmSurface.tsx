import { Laptop, Plus, Search, Server } from "lucide-react";
import { useMemo, useState, type KeyboardEvent } from "react";
import type { ComputerHealth, ComputerKind } from "@/platform/computers";
import type { SurfaceProps } from "@/platform/feature";
import { useClient } from "@/platform/client";
import { shellContext } from "@/platform/shell-context";
import { useComputers } from "@/platform/use-computers";
import { AgentMark, Button, cx, EmptyState, Icon, Input, Pill, SegmentedControl, StatusGlyph, SwarmIcon, STATUS_LABEL } from "@matrix-os/studio-ui";
import { agentsFixture, useAgentsActivity } from "./data";
import { FIXTURE_LABELS, FIXTURE_SWARM_QUESTIONS } from "./running-fixtures";
import { ago } from "./running-model";
import { openAgentTerminal } from "./RunningTab";
import { useAgentsView } from "./store";
import { chipCountsOf, chipMatches, matchesQuery, swarmRows, type SwarmChip, type SwarmRow } from "./swarm-model";

const CHIPS: ReadonlyArray<{ id: SwarmChip; label: string }> = [
  { id: "all", label: "All" }, { id: "needs-you", label: "Needs you" }, { id: "working", label: "Working" }, { id: "done", label: "Done" }, { id: "failed", label: "Failed" },
];
const PILL_TONE = { "needs-you": "needs-you", working: "working", done: "done", failed: "failed", idle: "neutral" } as const;

/** The group header's second line (5.2 "this Mac · local", "Hetzner VPS · Direct"): what we know about the computer. */
function computerDetail(kind: ComputerKind | undefined, health: ComputerHealth | undefined): string | null {
  if (health === "offline") return "offline";
  if (health === "reconnecting") return "reconnecting";
  if (kind === "this-mac") return "this Mac · local";
  if (kind === "ssh") return "SSH";
  if (kind === "cloud") return "cloud";
  return null;
}

/** Swarm overview (5.2 `3061:16356`): every agent on every computer in one tab, grouped by computer; blocked ones answer inline. */
export function SwarmSurface({ active }: SurfaceProps) {
  const client = useClient();
  const { computers } = useComputers();
  const activity = useAgentsActivity();
  const openNewAgent = useAgentsView((state) => state.openNewAgent);
  const [chip, setChip] = useState<SwarmChip>("all");
  const [query, setQuery] = useState("");
  // DESIGN FIXTURE: 5.2 draws the blocked agents' questions inline; Activity keeps its own section 90 items.
  const rows = useMemo(() => swarmRows(activity.nodes, agentsFixture() ? [...activity.entries, ...FIXTURE_SWARM_QUESTIONS] : activity.entries), [activity.nodes, activity.entries]);
  const counts = chipCountsOf(rows);
  const visible = rows.filter((row) => chipMatches(row, chip) && matchesQuery(row, query));
  const labelOf = (slot: string) => computers.find((c) => c.slot === slot)?.label ?? (agentsFixture() ? FIXTURE_LABELS[slot] : undefined) ?? (slot === "primary" ? "Main computer" : slot);
  const slots = [...new Set(visible.map((row) => row.entry.slot))];
  const computerCount = new Set(rows.map((row) => row.entry.slot)).size;

  if (!active) return null;
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface-base">
      {/* Beside an open right panel the header narrows: the count truncates and the filter shrinks; nothing paints over the panel. */}
      <header className="flex h-10 min-w-0 shrink-0 items-center gap-3 overflow-hidden border-b border-border-default px-4">
        <h1 className="type-body-strong m-0 shrink-0 text-text-primary">Swarm</h1>
        <span className="type-small min-w-0 truncate whitespace-nowrap text-text-muted">{rows.length} agents · {computerCount} {computerCount === 1 ? "computer" : "computers"}</span>
        <span className="min-w-0 flex-1" />
        <div className="shrink-0">
          <SegmentedControl<SwarmChip> label="Filter agents by state" variant="plain" value={chip} onChange={setChip}
            options={CHIPS.map((c) => ({ value: c.id, label: c.label, count: counts[c.id] }))} />
        </div>
        <Input aria-label="Filter agents" placeholder="Filter agents" value={query} onChange={(event) => setQuery(event.target.value)} className="w-[220px] min-w-[120px] shrink" lead={<Icon icon={Search} size={14} className="text-text-muted" />} />
        <Button variant="primary" size="sm" icon={Plus} className="shrink-0" onClick={() => openNewAgent()}>New task</Button>
      </header>
      {visible.length === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center">
          {activity.status === "loading" ? null : (
            <EmptyState icon={SwarmIcon} title={rows.length ? "Nothing matches" : "No agents yet"} description={rows.length ? "Clear the filter to see every agent." : "Start one on any computer."}
              actions={rows.length ? <Button variant="outline" onClick={() => { setChip("all"); setQuery(""); }}>Clear filter</Button> : <Button variant="primary" icon={Plus} onClick={() => openNewAgent()}>New task</Button>} />
          )}
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto pt-2">
          {slots.map((slot) => {
            const group = visible.filter((row) => row.entry.slot === slot);
            const known = computers.find((c) => c.slot === slot);
            const kind = known?.kind ?? (slot === "this-mac" ? "this-mac" : undefined);
            const detail = computerDetail(kind, known?.health);
            return (
              <section key={slot} aria-label={labelOf(slot)}>
                <h2 className="m-0 flex h-[30px] items-center gap-2 border-y border-border-default bg-surface-sunken px-4">
                  <Icon icon={kind === "this-mac" ? Laptop : Server} size={16} className="text-text-muted" />
                  <span className="type-small-medium text-text-primary">{labelOf(slot)}</span>
                  {detail ? <span className="type-small truncate text-text-muted">{detail}</span> : null}
                  <span className="min-w-0 flex-1" />
                  <span className="type-caption text-text-faint">{group.length} {group.length === 1 ? "agent" : "agents"}</span>
                </h2>
                {group.map((row) => <Row key={row.entry.node.id} row={row} onOpen={() => openAgentTerminal(client, { slot, workspaceId: row.entry.node.workspaceId, tabId: row.entry.node.tabId, title: row.entry.node.name })}
                  onSend={async (text) => {
                    try {
                      await client.computer(slot).agents.nodes.send({ nodeId: row.entry.node.id, text });
                      shellContext(client).notify({ tone: "success", title: `Sent to ${row.entry.node.name}` });
                      await activity.reload();
                    } catch (error: unknown) {
                      console.warn("[agents] swarm reply failed", error instanceof Error ? error.name : "UnknownError");
                      shellContext(client).notify({ tone: "error", title: "Couldn't send", body: "Try again in a moment." });
                    }
                  }} />)}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Row({ row, onOpen, onSend }: { row: SwarmRow; onOpen(): void; onSend(text: string): Promise<void> }) {
  const { node } = row.entry;
  const [reply, setReply] = useState("");
  const send = (text: string) => { if (text.trim()) void onSend(text.trim()).then(() => setReply("")); };
  const onKey = (event: KeyboardEvent<HTMLInputElement>) => { if (event.key === "Enter") send(reply); };
  return (
    <div>
      <button type="button" onClick={onOpen} className="flex h-10 w-full items-center gap-2.5 px-4 text-left hover:bg-surface-hover">
        <StatusGlyph status={row.status} />
        <AgentMark agent={node.harness ?? node.template ?? "shell"} />
        <span className="type-body-medium shrink-0 text-text-primary">{node.name}</span>
        {node.labels.project ? <span className="type-mono shrink-0 text-text-muted">{node.labels.project}</span> : null}
        <span className="min-w-0 flex-1" />
        <span className={cx("type-small min-w-0 truncate", row.status === "failed" ? "text-tint-text-failed" : "text-text-muted")}>{node.statusMessage ?? (node.exitCode ? `exit ${node.exitCode}` : "")}</span>
        <span className="type-small w-11 shrink-0 text-right text-text-faint">{ago(node.lastProgressAt, new Date())}</span>
        <span className="flex w-[76px] shrink-0 justify-end"><Pill tone={PILL_TONE[row.status]}>{STATUS_LABEL[row.status]}</Pill></span>
      </button>
      {row.question ? (
        <div className="mr-4 mb-2.5 ml-[62px] flex flex-col gap-2 rounded-lg bg-tint-needs-you px-3 py-2.5">
          <span className="type-body text-tint-text-needs-you">{row.question.preview ?? row.question.title}</span>
          <span className="flex items-center gap-2">
            {row.question.suggestedReplies.map((text, index) => (
              <Button key={text} size="sm" variant={index === 0 ? "primary" : "outline"} onClick={() => send(text)}>{text}</Button>
            ))}
            <Input aria-label={`Reply to ${node.name}`} placeholder={`Reply to ${node.harness ?? "agent"}…`} value={reply} maxLength={4000}
              onChange={(event) => setReply(event.target.value)} onKeyDown={onKey} className="min-w-0 flex-1" />
            <Button size="sm" variant="ghost" onClick={onOpen}>Jump</Button>
          </span>
        </div>
      ) : null}
    </div>
  );
}
