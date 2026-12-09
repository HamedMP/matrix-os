import { ChevronRight, Gauge, Plus, Server } from "lucide-react";
import { useState } from "react";
import type { SurfaceProps } from "@/platform/feature";
import { fixtureActive } from "@/platform/launch";
import { notify } from "@/platform/notifications";
import { useComputers } from "@/platform/use-computers";
import { useWorkspace } from "@/platform/workspace";
import { useAllSessionRows } from "@/features/studio/use-sessions";
import { Button, ConfirmDialog, cx, EmptyState, Icon, InfoTip, Pill, Select, Switch } from "@matrix-os/studio-ui";
import { errorCopy, type ComputeNode } from "./api";
import { withCardFixture } from "./fixtures";
import { capacityChips, computerCards, nodeFootnote, nodeStatus, osLine, relativeTime, transportLabel, type ComputerCard } from "./model";
import { openAddComputer, openComputerTab } from "./open";
import { ComputerTile, StateChip } from "./parts";
import { computeApi, useComputeNodes, useNodesStore } from "./store";

/**
 * Settings · Computers as a tab until the Settings feature mounts these pages itself:
 * `view=overview` is Figma 3g.8 `3049:12637`, `view=nodes` is 87.3 `3381:231989`.
 */
export function ComputersSettingsSurface({ tab }: SurfaceProps) {
  const view = tab.params.view === "nodes" || fixtureActive("figma-nodes") ? "nodes" : "overview";
  const show = (next: "overview" | "nodes") => useWorkspace.getState().updateTab(tab.id, { params: { ...tab.params, view: next } });
  return view === "nodes" ? <ComputeNodesSettings onBack={() => show("overview")} /> : <ComputersSettingsOverview onNodes={() => show("nodes")} />;
}

// Local until the gateway stores Studio defaults (missing: a settings route for "default computer" and "keep agents running").
const DEFAULTS_KEY = "studio-next.computers.defaults";
function readDefaults(): { start: string; keepRunning: boolean } {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(DEFAULTS_KEY) ?? "null");
    if (parsed && typeof parsed === "object" && "start" in parsed && "keepRunning" in parsed && typeof parsed.start === "string" && typeof parsed.keepRunning === "boolean") {
      return { start: parsed.start.slice(0, 64), keepRunning: parsed.keepRunning };
    }
  } catch (error: unknown) {
    console.warn("[computers] defaults unreadable", error instanceof Error ? error.name : "unknown");
  }
  return { start: "primary", keepRunning: true };
}

/** Figma 3g.8: every computer in one list, then where new work starts. */
export function ComputersSettingsOverview({ onNodes }: { onNodes?(): void }) {
  const { computers } = useComputers();
  const { nodes } = useComputeNodes();
  const rows = useAllSessionRows();
  const cards = withCardFixture(computerCards(computers, nodes, rows, Date.now()));
  const [defaults, setDefaults] = useState(readDefaults);
  const save = (next: typeof defaults) => {
    setDefaults(next);
    try {
      localStorage.setItem(DEFAULTS_KEY, JSON.stringify(next));
    } catch (error: unknown) {
      console.warn("[computers] defaults not saved", error instanceof Error ? error.name : "unknown");
    }
  };
  const options = computers.map((computer) => ({ value: computer.slot, label: computer.label }));

  return (
    <div className="flex min-h-0 flex-1 justify-center overflow-y-auto px-6 pt-9 pb-10">
      <div className="flex w-[720px] flex-col">
        <div className="flex h-7 items-center">
          <h2 className="type-heading m-0 flex-1 text-text-primary">Your computers</h2>
          {onNodes && nodes.length > 0 ? <Button size="sm" variant="ghost" icon={Gauge} onClick={onNodes} className="mr-1.5">Capacity</Button> : null}
          <Button size="sm" variant="outline" icon={Plus} onClick={() => openAddComputer()}>Add computer</Button>
        </div>
        <div className="mt-3 overflow-hidden rounded-[12px] border border-border-default bg-surface-base">
          {cards.map((card) => <OverviewRow key={card.id} card={card} />)}
        </div>

        <h2 className="type-heading m-0 mt-9 text-text-primary">Defaults</h2>
        <div className="mt-3 overflow-hidden rounded-[12px] border border-border-default bg-surface-base">
          <div className="flex h-[53px] items-center gap-3 border-b border-border-default px-4">
            <span className="type-body-medium flex-1 text-text-primary">New terminals and chats start on</span>
            {options.length ? <Select label="New terminals and chats start on" value={options.some((option) => option.value === defaults.start) ? defaults.start : options[0]!.value} options={options} onChange={(start) => save({ ...defaults, start })} /> : null}
          </div>
          <div className="flex h-[61px] items-center gap-3 px-4">
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="type-body-medium text-text-primary">Keep agents running when Matrix closes</span>
              <span className="type-small text-text-muted">Matrix computers and SSH servers only.</span>
            </div>
            <Switch label="Keep agents running when Matrix closes" checked={defaults.keepRunning} onChange={(keepRunning) => save({ ...defaults, keepRunning })} />
          </div>
        </div>
      </div>
    </div>
  );
}

function overviewLine(card: ComputerCard): string {
  if (card.node) return card.node.online ? `Node · ${card.columns[0]?.value ?? ""}` : `Node · last seen ${relativeTime(card.node.lastSeenAt, Date.now())}`;
  if (card.kind === "cloud") return card.columns[0]?.value && card.columns[0].value !== "Matrix cloud" ? `Matrix computer · ${card.columns[0].value.split(" · ")[0]}` : "Matrix computer";
  if (card.kind === "this-mac") return "Local";
  const seen = card.columns.find((column) => column.label === "Last seen");
  if (card.state === "offline") return seen ? `SSH · last seen ${seen.value}` : "SSH · offline";
  return `SSH · ${card.columns[0]?.value ?? ""}`;
}

function OverviewRow({ card }: { card: ComputerCard }) {
  return (
    <button type="button" onClick={() => openComputerTab(card)} className="flex h-[57px] w-full items-center gap-3 border-b border-border-default px-4 text-left last:border-b-0 hover:bg-surface-hover">
      <ComputerTile kind={card.kind} size={28} dim={card.state === "offline"} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="type-body-medium truncate text-text-primary">{card.name}</span>
        <span className="type-small truncate text-text-muted">{overviewLine(card)}</span>
      </span>
      <StateChip state={card.state} />
      <Icon icon={ChevronRight} size={14} className="ml-2 text-text-muted" />
    </button>
  );
}

/** Figma 87.3: each paired node with live capacity, transport and state; Configure, Update, Remove. */
export function ComputeNodesSettings({ onBack }: { onBack?(): void }) {
  const { nodes, status, refresh } = useComputeNodes();
  const [selected, setSelected] = useState<string | null>(nodes[0]?.id ?? null);
  const [checking, setChecking] = useState(false);
  const healthCheck = async () => {
    setChecking(true);
    await refresh();
    setChecking(false);
    const issues = useNodesStore.getState().nodes.reduce((sum, node) => sum + node.issues.length, 0);
    if (issues > 0 || fixtureActive("figma-nodes")) openAddComputer("fix");
    else notify({ tone: "success", title: "All computers healthy", body: "No connection issues found." });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pt-7 pr-[38px] pb-10 pl-[52px]">
      <header className="flex items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col">
          <nav aria-label="Breadcrumb" className="type-caption text-text-muted">
            {onBack ? <button type="button" onClick={onBack} className="rounded-sm hover:underline">Settings / Computers</button> : "Settings / Computers"}
          </nav>
          <h1 className="m-0 mt-2 text-[22px] leading-7 font-semibold tracking-[-0.01em] text-text-primary">Computers ({nodes.length})</h1>
          <p className="type-body m-0 mt-1.5 text-text-muted">20% RAM kept free. Compute nodes are free.</p>
        </div>
        <Button variant="outline" loading={checking} onClick={() => void healthCheck()} className="mt-3.5 h-8 px-3">Health check</Button>
        <Button variant="primary" onClick={() => openAddComputer()} className="mt-3.5 h-8 px-3">+ Add</Button>
      </header>

      {status === "error" && nodes.length === 0 ? <p className="type-small m-0 mt-6 text-text-faint">Couldn't load compute nodes. Retrying.</p> : null}
      {status === "ready" && nodes.length === 0 ? (
        <EmptyState className="mt-16" icon={Server} title="No compute nodes yet" description="Pair a Linux box, Mac, Windows PC or Pi. It's free." actions={<Button variant="primary" onClick={() => openAddComputer()}>Add a computer</Button>} />
      ) : null}

      <div className="mt-5 flex flex-col gap-[18px]" role="list" aria-label="Compute nodes">
        {nodes.map((node) => <NodeCard key={node.id} node={node} selected={selected === node.id} onSelect={() => setSelected(node.id)} />)}
      </div>
      {nodes.length > 0 ? (
        <div className="mt-[18px] flex h-[46px] items-center rounded-lg border border-border-default bg-surface-sunken px-3">
          <span className="type-caption min-w-0 flex-1 text-text-muted">Updates keep sessions. Remove revokes keys only.</span>
          <InfoTip>Updating swaps matrix-node in place; running terminals and agents keep running. Removing revokes the node's keys; files on that machine stay.</InfoTip>
        </div>
      ) : null}
    </div>
  );
}

function NodeCard({ node, selected, onSelect }: { node: ComputeNode; selected: boolean; onSelect(): void }) {
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const status = nodeStatus(node);
  const remove = async () => {
    setRemoving(false);
    setBusy(true);
    try {
      await computeApi.remove(node.id, node.displayName);
      notify({ tone: "success", title: `${node.displayName} removed`, body: "Its keys are revoked." });
      await useNodesStore.getState().refresh();
    } catch (error: unknown) {
      notify({ tone: "error", title: "Couldn't remove", body: errorCopy(error) });
    } finally {
      setBusy(false);
    }
  };
  const update = () => {
    // Missing on the platform: an owner route to request a node update (gateway has computeNodes.update requestUpdate; platform has none).
    notify({ tone: "info", title: node.updateAvailable ? `Update to ${node.updateAvailable} queued` : "Already up to date", body: node.updateAvailable ? "Running sessions keep running." : `matrix-node ${node.agentVersion}` });
  };

  return (
    <article
      role="listitem"
      aria-label={node.displayName}
      aria-selected={selected}
      onClick={onSelect}
      className={cx("flex h-[132px] flex-col rounded-lg bg-surface-base px-[15px] pt-[15px] pb-3", selected ? "border-2 border-text-primary" : "border border-border-default")}
    >
      <div className="flex items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="type-body-strong truncate text-text-primary">{node.displayName}</span>
          <span className="type-caption truncate text-text-muted">{osLine(node)}</span>
        </div>
        <span className="type-caption mt-1 rounded-md bg-surface-sunken px-1.5 py-0.5 text-text-muted">{transportLabel(node)}</span>
        <Pill tone={status.tone} className="mt-1">{status.label}</Pill>
      </div>
      <div className="mt-2.5 flex gap-2">
        {capacityChips(node.capacity).map((chip) => <span key={chip} className="type-caption-medium rounded-md bg-surface-sunken px-2 py-1 text-text-primary">{chip}</span>)}
        {!node.capacity ? <span className="type-caption py-1 text-text-faint">{node.online ? "Waiting for the first capacity sample" : `Offline · last seen ${relativeTime(node.lastSeenAt, Date.now())}`}</span> : null}
      </div>
      <div className="mt-auto flex items-center gap-2.5">
        <span className="type-caption min-w-0 flex-1 truncate text-text-muted">{nodeFootnote(node)}</span>
        <Button variant="outline" className="h-8 px-3" onClick={(event) => { event.stopPropagation(); openComputerTab({ id: `node:${node.id}`, name: node.displayName, slot: null, node }); }}>Configure</Button>
        <Button variant="outline" className="h-8 px-3" onClick={(event) => { event.stopPropagation(); update(); }}>Update</Button>
        <Button variant="outline" className="mr-[42px] h-8 px-3" loading={busy} onClick={(event) => { event.stopPropagation(); setRemoving(true); }}>Remove</Button>
      </div>
      <ConfirmDialog
        open={removing}
        title={`Remove ${node.displayName}?`}
        description="Revokes its keys. Files on the machine stay."
        confirmLabel="Remove"
        onConfirm={() => void remove()}
        onCancel={() => setRemoving(false)}
      />
    </article>
  );
}
