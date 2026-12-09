import { ExternalLink, SquareTerminal } from "lucide-react";
import { useClient } from "@/platform/client";
import type { SurfaceProps } from "@/platform/feature";
import { fixtureActive } from "@/platform/launch";
import { notify } from "@/platform/notifications";
import { shellContext } from "@/platform/shell-context";
import { useComputers } from "@/platform/use-computers";
import { useAllSessionRows } from "@/features/studio/use-sessions";
import { useRunCommand } from "@/shell/commands";
import { useComputerFilter } from "@/shell/computer-filter";
import { Button, EmptyState, Icon, TerminalCard } from "@matrix-os/studio-ui";
import { FIXTURE_COMPUTER_TAB } from "./fixtures";
import { computerCards, formatBytes, OS_NAME, runningSummary, transportLabel } from "./model";
import { computerGlyph, StateChip } from "./parts";
import { useComputeNodes } from "./store";

/** Figma 3b.17 `3090:46188`: one computer in its own tab: state, where it is, its numbers, what runs there. */
export function ComputerTabSurface({ tab }: SurfaceProps) {
  const client = useClient();
  const run = useRunCommand();
  const setOnly = useComputerFilter((state) => state.set);
  const { computers } = useComputers();
  const { nodes } = useComputeNodes();
  const rows = useAllSessionRows();
  const cardId = typeof tab.params.card === "string" ? tab.params.card : "";
  const card = computerCards(computers, nodes, rows, Date.now()).find((candidate) => candidate.id === cardId);
  const figma = fixtureActive("figma") && card?.slot === "build-server";

  if (!card) {
    return <EmptyState className="m-auto" icon={SquareTerminal} title="Computer not found" description="It was removed or isn't paired yet." />;
  }

  const sessions = card.slot ? rows.filter((row) => row.computer === card.slot) : [];
  const node = card.node;
  const address = figma ? FIXTURE_COMPUTER_TAB.address
    : node ? [node.osLabel ?? OS_NAME[node.os], node.arch, transportLabel(node), `host agent ${node.agentVersion}`].join(" · ")
      : card.kind === "cloud" ? "Matrix cloud" : card.columns[0]?.value ?? "";
  const stats = figma ? FIXTURE_COMPUTER_TAB.stats : node ? [
    { label: "Running", value: node.runningAgents ? `${node.runningAgents} ${node.runningAgents === 1 ? "agent" : "agents"}` : "Nothing running" },
    { label: "CPU / memory", value: node.capacity ? `load ${node.capacity.cpu.load1m.toFixed(1)} · ${formatBytes(node.capacity.memory.availableBytes)} of ${formatBytes(node.capacity.memory.totalBytes)} free` : "Not reported" },
    { label: "Ports", value: "Not reported" },
    { label: "Disk", value: node.capacity ? `${formatBytes(node.capacity.disk.freeBytes)} free` : "Not reported" },
  ] : [
    { label: "Running", value: runningSummary(sessions.length) },
    { label: "CPU / memory", value: "Not reported" },
    { label: "Ports", value: "Not reported" },
    { label: "Disk", value: "Not reported" },
  ];

  const newTerminal = () => {
    if (!card.slot) {
      notify({ tone: "info", title: "Terminals on paired nodes come next", body: "Use the Main computer for now." });
      return;
    }
    setOnly(card.slot);
    run("terminal.new");
  };
  const openWindow = () => {
    const url = new URL(location.href);
    url.searchParams.set("rail", "computers");
    const opened = window.open(url.toString(), "_blank", "noopener");
    if (!opened) shellContext(client).notify({ tone: "info", title: "New windows open in the desktop app", body: "This page can't open another window." });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pt-5 pb-8">
      <header className="flex h-[30px] items-center gap-3">
        <Icon icon={computerGlyph(card.kind)} size={20} className="text-text-primary" />
        <h1 className="type-title m-0 truncate text-text-primary">{card.name}</h1>
        <StateChip state={card.state} />
        <span className="type-small min-w-0 flex-1 truncate text-text-muted">{address}</span>
        <Button size="sm" variant="outline" icon={ExternalLink} onClick={openWindow}>Open in new window</Button>
        <Button size="sm" variant="primary" icon={SquareTerminal} disabled={card.state === "offline"} onClick={newTerminal}>New terminal here</Button>
      </header>

      <div className="mt-[17px] grid grid-cols-4 gap-[13px]">
        {stats.map((stat) => (
          <div key={stat.label} className="flex h-16 flex-col justify-center gap-0.5 rounded-lg border border-border-default bg-surface-base px-3">
            <span className="type-small text-text-muted">{stat.label}</span>
            <span className="truncate text-[15px] leading-5 font-semibold text-text-primary">{stat.value}</span>
          </div>
        ))}
      </div>

      <h2 className="type-body-medium m-0 mt-6 text-text-primary">Terminals and agents</h2>
      <div className="mt-3 grid grid-cols-[repeat(auto-fill,300px)] gap-3">
        {figma ? FIXTURE_COMPUTER_TAB.sessions.map((session) => (
          <TerminalCard key={session.title} title={session.title} status={session.status} where={session.meta} lastLine={session.line} onSelect={() => notify({ tone: "info", title: "Design fixture", body: "These sample sessions have no terminal behind them." })} />
        )) : sessions.map((row) => (
          <TerminalCard key={row.id} title={row.title} status={row.status} where={row.project?.name ?? card.name} {...(row.meta ? { meta: row.meta } : {})} onSelect={() => row.open(shellContext(client))} />
        ))}
      </div>
      {!figma && sessions.length === 0 ? <p className="type-small m-0 mt-1 text-text-faint">Nothing runs here yet.</p> : null}
    </div>
  );
}
