import { Download, MoreHorizontal, Plus, Server } from "lucide-react";
import { useRef, useState } from "react";
import { useStore } from "zustand";
import { useClient } from "@/platform/client";
import { fixtureActive } from "@/platform/launch";
import { shellContext } from "@/platform/shell-context";
import { useComputers, useComputersStore } from "@/platform/use-computers";
import { useAllSessionRows } from "@/features/studio/use-sessions";
import { useRunCommand } from "@/shell/commands";
import { useComputerFilter } from "@/shell/computer-filter";
import { Button, ComputerMark, ConfirmDialog, cx, Icon, IconButton, Menu, MenuItem, MenuSeparator, Pill } from "@matrix-os/studio-ui";
import { errorCopy } from "./api";
import { FIXTURE_SSH_HOSTS, withCardFixture } from "./fixtures";
import { computerCards, type ComputerCard } from "./model";
import { openAddComputer, openComputerSettings, openComputerTab, openSshDialog } from "./open";
import { identityChosen } from "./identity";
import { IdentityDialog } from "./IdentityDialog";
import { ComputerTile, StateChip } from "./parts";
import { computeApi, useComputeNodes, useNodesStore } from "./store";

/** Studio · Computers (Figma 3f.2 `3046:9018`): every computer with where, version and what runs there. */
export function ComputersPage() {
  const { computers, status } = useComputers();
  const { nodes, status: nodeStatus } = useComputeNodes();
  const rows = useAllSessionRows();
  const figma = fixtureActive("figma");
  const cards = withCardFixture(computerCards(computers, nodes, rows, Date.now()));
  const sshHosts = figma ? FIXTURE_SSH_HOSTS.slice(0, 2) : [];

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-7 pt-6 pb-8">
      <header className="flex h-7 items-center gap-2">
        <h1 className="type-title m-0 text-text-primary">Computers</h1>
        <span className="type-small text-text-faint">{cards.length}</span>
        <div className="flex-1" />
        <Button variant="outline" icon={Download} onClick={() => openSshDialog({ fromConfig: true })}>Import from ~/.ssh/config</Button>
        <Button variant="primary" icon={Plus} onClick={() => openAddComputer()}>Add computer</Button>
      </header>

      <div className="mt-4 flex flex-col gap-4" role="list" aria-label="Computers">
        {cards.map((card) => <ComputerCardView key={card.id} card={card} />)}
        {status === "loading" && cards.length === 0 ? <p className="type-small m-0 text-text-faint">Loading computers…</p> : null}
        {status === "error" && nodeStatus === "error" && cards.length === 0 ? <p className="type-small m-0 text-text-faint">Couldn't load computers. Retrying.</p> : null}
      </div>

      {sshHosts.length > 0 ? (
        <section className="mt-6 flex flex-col gap-2" aria-label="Found in ~/.ssh/config">
          <div className="flex items-baseline gap-2">
            <h2 className="type-body-medium m-0 text-text-primary">Found in ~/.ssh/config</h2>
            <span className="type-caption text-text-faint">not added yet</span>
          </div>
          <div className="overflow-hidden rounded-lg border border-border-default">
            {sshHosts.map((host) => (
              <div key={host.name} className="flex h-11 items-center gap-3 border-b border-border-default px-3.5 last:border-b-0">
                <Icon icon={Server} size={16} className="text-text-muted" />
                <span className="type-body-medium text-text-primary">{host.name}</span>
                <span className="type-mono min-w-0 flex-1 truncate text-text-muted">{host.address}</span>
                <Button size="sm" variant="outline" icon={Plus} onClick={() => openSshDialog({ name: host.name, target: host.address.split(" ")[0] ?? host.name })}>Add</Button>
              </div>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}

function ComputerCardView({ card }: { card: ComputerCard }) {
  const client = useClient();
  const run = useRunCommand();
  const setOnly = useComputerFilter((state) => state.set);
  const refreshComputers = useStore(useComputersStore, (state) => state.refresh);
  const moreRef = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const computer = useStore(useComputersStore, (state) => state.computers.find((candidate) => candidate.slot === card.slot));
  const dim = card.state === "offline";
  const ctx = () => shellContext(client);

  const newTerminal = () => {
    if (card.slot) setOnly(card.slot);
    run("terminal.new");
  };
  const retry = async () => {
    setBusy(true);
    await Promise.all([refreshComputers(client), useNodesStore.getState().refresh()]);
    setBusy(false);
  };
  const remove = async () => {
    setRemoving(false);
    if (!card.node) {
      ctx().notify({ tone: "info", title: "Can't remove this one here yet", body: "Platform computers are removed from Billing." });
      return;
    }
    setBusy(true);
    try {
      await computeApi.remove(card.node.id, card.node.displayName);
      ctx().notify({ tone: "success", title: `${card.name} removed`, body: "Its keys are revoked." });
      await useNodesStore.getState().refresh();
    } catch (error: unknown) {
      ctx().notify({ tone: "error", title: "Couldn't remove", body: errorCopy(error) });
    } finally {
      setBusy(false);
    }
  };
  const update = () => ctx().notify({ tone: "info", title: "Update requested", body: "Running sessions keep running." });

  const action = card.action === "update" ? <Button size="sm" variant="outline" onClick={update}>Update</Button>
    : card.action === "terminal" ? <Button size="sm" variant="outline" onClick={newTerminal}>Open terminal</Button>
      : card.action === "retry" ? <Button size="sm" variant="outline" loading={busy} onClick={() => void retry()}>Retry now</Button>
        : card.action === "remove" ? <Button size="sm" variant="ghost" loading={busy} onClick={() => setRemoving(true)} className="text-text-muted">Remove</Button> : null;

  return (
    <article
      role="listitem"
      aria-label={card.name}
      onDoubleClick={() => openComputerTab(card)}
      className="flex h-[78px] items-center rounded-lg border border-border-default bg-surface-base pr-4 pl-4"
    >
      <ComputerTile kind={card.kind} dim={dim} />
      <div className="ml-4 flex w-[236px] min-w-0 shrink-0 flex-col items-start gap-1.5">
        <div className="flex max-w-full min-w-0 items-center gap-2 pr-3">
          <button type="button" title={card.name} onClick={() => openComputerTab(card)} className={cx("type-body-medium min-w-0 truncate rounded-sm hover:underline", dim ? "text-text-muted" : "text-text-primary")}>
            {card.name}
          </button>
          <Pill tone={card.badge === "Matrix" ? "brand" : "neutral"}>{card.badge}</Pill>
          {computer && identityChosen(computer.slot) ? <ComputerMark identity={computer.identity} /> : null}
        </div>
        <StateChip state={card.state} />
      </div>
      {card.columns.map((column) => (
        <div key={column.label} className="flex w-[166px] min-w-0 shrink-0 flex-col gap-0.5">
          <span className="type-caption text-text-faint">{column.label}</span>
          <span className="type-small truncate text-text-primary">{column.value}</span>
        </div>
      ))}
      <div className="flex min-w-0 flex-1 justify-end">{action}</div>
      <IconButton ref={moreRef} icon={MoreHorizontal} label={`More for ${card.name}`} className="ml-4" active={menu} onClick={() => setMenu((open) => !open)} />
      <Menu label={`${card.name} actions`} anchor={moreRef} open={menu} onClose={() => setMenu(false)} align="end" width={200}>
        <MenuItem onSelect={() => { setMenu(false); openComputerTab(card); }}>Open in tab</MenuItem>
        <MenuItem disabled={card.state === "offline" || !card.slot} onSelect={() => { setMenu(false); newTerminal(); }}>New terminal here</MenuItem>
        <MenuItem onSelect={() => { setMenu(false); void retry(); }}>Check again</MenuItem>
        <MenuItem disabled={!computer} onSelect={() => { setMenu(false); setPicking(true); }}>Icon and color…</MenuItem>
        <MenuItem onSelect={() => { setMenu(false); openComputerSettings(); }}>Computer settings…</MenuItem>
        <MenuSeparator />
        <MenuItem destructive disabled={card.slot === "primary"} onSelect={() => { setMenu(false); setRemoving(true); }}>Remove…</MenuItem>
      </Menu>
      {picking && computer ? <IdentityDialog computer={computer} onClose={() => setPicking(false)} /> : null}
      <ConfirmDialog
        open={removing}
        title={`Remove ${card.name}?`}
        description="Revokes its keys. Files on the machine stay."
        confirmLabel="Remove"
        onConfirm={() => void remove()}
        onCancel={() => setRemoving(false)}
      />
    </article>
  );
}
