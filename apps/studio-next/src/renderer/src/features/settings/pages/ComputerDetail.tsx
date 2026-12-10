import { ExternalLink, RefreshCw, SquareTerminal } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button, ComputerMark, ConfirmDialog, Dialog, EmptyState, Field, InfoTip, Input, Pill, SettingsRow, Switch, type PillTone } from "@matrix-os/studio-ui";
import { notify } from "@/platform/notifications";
import { useComputers } from "@/platform/use-computers";
import { useRunCommand } from "@/shell/commands";
import { useComputerFilter } from "@/shell/computer-filter";
import { errorCopy, type Readiness } from "@/features/computers/api";
import { IdentityDialog } from "@/features/computers/IdentityDialog";
import { cleanName, MAX_NAME, originalName, useComputerNames } from "@/features/computers/labels";
import { readinessRows } from "@/features/computers/model";
import { openComputerTab } from "@/features/computers/open";
import { ComputerTile, StateChip } from "@/features/computers/parts";
import { computeApi, useNodesStore } from "@/features/computers/store";
import { healthChecks, probeComputer, type HealthProbe } from "../data/computer-health";
import { useLocalPrefs } from "../data/local-prefs";
import { saveOwnerPref } from "../data/owner-prefs";
import { Card, Section } from "../parts";
import { leaveSettings, useSettings } from "../store";
import { computerLine, useComputerCards } from "./Computers";

const PILL: Record<"ok" | "failed" | "running" | "pending", { label: string; tone: PillTone }> = {
  ok: { label: "Done", tone: "done" }, failed: { label: "Failed", tone: "failed" }, running: { label: "Checking…", tone: "info" }, pending: { label: "Waiting", tone: "neutral" },
};

/**
 * Settings · Computers › one computer (3g.8 chevron): identity, live status, readiness checks, its
 * role, and Rename / Remove. Inventory computers are checked through their own gateway; paired
 * matrix-node machines through the platform's readiness route.
 */
export function ComputerDetail({ cardId }: { cardId: string }) {
  const { cards, loading } = useComputerCards();
  const { computers } = useComputers();
  const open = useSettings((state) => state.open);
  const prefs = useLocalPrefs();
  const run = useRunCommand();
  const rename = useComputerNames((state) => state.rename);
  const card = cards.find((candidate) => candidate.id === cardId);
  const computer = card?.slot ? computers.find((candidate) => candidate.slot === card.slot) ?? null : null;
  const [probe, setProbe] = useState<HealthProbe | null>(null);
  const [readiness, setReadiness] = useState<Readiness | null>(null);
  const [checking, setChecking] = useState(false);
  const [dialog, setDialog] = useState<"rename" | "identity" | "remove" | null>(null);
  const [removing, setRemoving] = useState(false);
  const slot = card?.slot ?? null;
  const nodeId = card?.node?.id ?? null;

  const check = useCallback(async () => {
    setChecking(true);
    try {
      if (slot) {
        setProbe(null);
        setProbe(await probeComputer(slot));
      } else if (nodeId) {
        setReadiness(await computeApi.readiness(nodeId));
      }
    } catch (error: unknown) {
      console.warn("[settings] readiness unavailable", error instanceof Error ? error.message : typeof error);
      notify({ tone: "error", title: "Couldn't check this computer", body: errorCopy(error) });
    } finally {
      setChecking(false);
    }
  }, [slot, nodeId]);
  useEffect(() => { void check(); }, [check]);

  if (!card) {
    return loading ? null : (
      <EmptyState className="mt-16 self-center" icon={SquareTerminal} title="Computer not found" description="It was removed or isn't paired yet." actions={<Button size="sm" variant="outline" onClick={() => open("computers")}>All computers</Button>} />
    );
  }

  const isMain = card.slot === "primary";
  const isDefault = card.slot !== null && prefs.defaultComputer === card.slot;
  const checks = slot
    ? healthChecks(probe).map((row) => ({ id: row.id, title: row.title, detail: row.detail, pill: PILL[row.state] }))
    : readiness ? readinessRows(readiness).map((row) => ({ id: row.id, title: row.title, detail: row.detail, pill: row.pill })) : [];
  const failing = checks.filter((row) => row.pill.tone === "failed").length;

  const remove = async () => {
    if (!card.node) return;
    setDialog(null);
    setRemoving(true);
    try {
      await computeApi.remove(card.node.id, card.node.displayName);
      notify({ tone: "success", title: `${card.name} removed`, body: "Its keys are revoked. Files on it stay." });
      await useNodesStore.getState().refresh();
      open("computers");
    } catch (error: unknown) {
      notify({ tone: "error", title: "Couldn't remove", body: errorCopy(error) });
    } finally {
      setRemoving(false);
    }
  };

  return (
    <div className="flex flex-col">
      <header className="flex items-center gap-3">
        {computer ? <ComputerMark identity={computer.identity} size="lg" /> : <ComputerTile kind={card.kind} size={28} />}
        <div className="flex min-w-0 flex-1 flex-col">
          <h2 className="type-title m-0 truncate text-text-primary">{card.name}</h2>
          <span className="type-small truncate text-text-muted">{computerLine(card)}</span>
        </div>
        <StateChip state={card.state} />
        <Button size="sm" variant="outline" icon={ExternalLink} onClick={() => openComputerTab(card)}>Open</Button>
        {card.slot ? (
          <Button size="sm" variant="primary" icon={SquareTerminal} disabled={card.state === "offline"} onClick={() => { useComputerFilter.getState().set(card.slot!); leaveSettings(); run("terminal.new"); }}>New terminal</Button>
        ) : null}
      </header>

      <Section title="Identity" className="mt-7">
        <Card>
          <SettingsRow title="Name" description={card.slot && originalName(card.slot) && originalName(card.slot) !== card.name ? `Was ${originalName(card.slot)}. Saved on this device.` : undefined} control={<Button size="sm" variant="outline" onClick={() => setDialog("rename")}>Rename</Button>} />
          {computer ? (
            <SettingsRow title="Icon and color" description="Tabs, the sidebar and the status bar use it." control={<span className="flex items-center gap-2"><ComputerMark identity={computer.identity} /><Button size="sm" variant="outline" onClick={() => setDialog("identity")}>Change</Button></span>} />
          ) : null}
        </Card>
      </Section>

      <Section title="Status" className="mt-7">
        <Card>
          {card.columns.map((column) => {
            // The live probe knows the version the inventory doesn't report.
            const value = column.label === "Version" && probe?.info?.version ? `${probe.info.version}${probe.info.updateChannel ? ` · ${probe.info.updateChannel}` : ""}` : column.value;
            return <SettingsRow key={column.label} title={column.label} control={<span className="type-body text-text-muted">{value}</span>} />;
          })}
        </Card>
      </Section>

      <Section
        title="Readiness"
        description={checks.length && !checking ? (failing ? `${failing} ${failing === 1 ? "check needs" : "checks need"} attention.` : "Everything answers.") : undefined}
        action={<Button size="sm" variant="ghost" icon={RefreshCw} loading={checking} onClick={() => void check()}>Check again</Button>}
        className="mt-7"
      >
        <Card label="Readiness checks">
          {checks.length === 0 ? <p className="type-small m-0 px-4 py-3 text-text-muted">{checking ? "Checking…" : "No checks reported yet."}</p> : null}
          {checks.map((row) => <SettingsRow key={row.id} title={row.title} description={row.detail} control={<Pill tone={row.pill.tone}>{row.pill.label}</Pill>} />)}
        </Card>
      </Section>

      <Section title="Role" className="mt-7">
        <Card>
          <SettingsRow
            title={isMain ? "Main computer" : card.node ? "Compute node" : "Additional computer"}
            description={isMain ? "Holds your home, chats and settings." : card.node ? "Runs terminals and agents for you. Your data stays on the main computer." : "Runs terminals, chats and agents on its own files."}
            control={<InfoTip label="About roles">The main computer is your Matrix home. Other computers run work where their files and tools are; the sidebar groups everything by computer.</InfoTip>}
          />
          {card.slot ? (
            <SettingsRow title="New terminals and chats start here" control={<Switch label="New terminals and chats start here" checked={isDefault} disabled={card.state === "offline"} onChange={(value) => void saveOwnerPref("computer-defaults", { defaultComputer: value ? card.slot! : "primary" })} />} />
          ) : null}
        </Card>
      </Section>

      {card.node ? (
        <Section title="Remove" className="mt-7">
          <Card>
            <SettingsRow title={`Remove ${card.name}`} description="Revokes its keys. Files on the machine stay." control={<Button size="sm" variant="destructive" loading={removing} onClick={() => setDialog("remove")}>Remove</Button>} />
          </Card>
        </Section>
      ) : null}

      {dialog === "rename" ? <RenameDialog current={card.name} original={card.slot ? originalName(card.slot) ?? null : null} onClose={() => setDialog(null)} onSave={(name) => { rename(card.id, name); setDialog(null); }} /> : null}
      {dialog === "identity" && computer ? <IdentityDialog computer={computer} onClose={() => setDialog(null)} /> : null}
      <ConfirmDialog open={dialog === "remove"} title={`Remove ${card.name}?`} description="Revokes its keys. Files on the machine stay." confirmLabel="Remove" onConfirm={() => void remove()} onCancel={() => setDialog(null)} />
    </div>
  );
}

function RenameDialog({ current, original, onClose, onSave }: { current: string; original: string | null; onClose(): void; onSave(name: string | null): void }) {
  const [name, setName] = useState(current);
  const clean = cleanName(name);
  return (
    <Dialog
      open
      onClose={onClose}
      width={380}
      title="Rename computer"
      description="Shown in the sidebar, tabs and status bar on this device."
      footer={(
        <>
          {original && original !== current ? <Button variant="ghost" className="mr-auto" onClick={() => onSave(null)}>Use “{original}”</Button> : null}
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!clean} onClick={() => onSave(clean)}>Save</Button>
        </>
      )}
    >
      <form onSubmit={(event) => { event.preventDefault(); if (clean) onSave(clean); }}>
        <Field label="Name">{(id) => <Input id={id} data-autofocus value={name} maxLength={MAX_NAME} onChange={(event) => setName(event.target.value)} className="w-full" />}</Field>
      </form>
    </Dialog>
  );
}
