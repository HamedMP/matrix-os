"use client";
import { useEffect, useRef, useState } from "react";
import { InfoTip } from "../studio/primitives/InfoTip";
import { MachineChip } from "../studio/primitives/MachineChip";
import { Pill } from "../studio/primitives/Pill";
import { WORKSPACE_HOST_PATH, OwnedWorkspaceHostResponseSchema, type OwnedComputerSummary } from "@matrix-os/contracts";
import { Button } from "../Button";
import { Dialog } from "../Dialog";
import { DialogTitle } from "../DialogTitle";
import { DialogFooter } from "../DialogFooter";
import { ownedComputerLastSeenLabel, type OwnedComputersTransport } from "./owned-computers-model";

type Discovery = ReturnType<typeof OwnedWorkspaceHostResponseSchema.parse>;

export function HostComputerPanel({ transport, computers, now, onBack }: {
  transport: OwnedComputersTransport; computers: readonly OwnedComputerSummary[]; now: Date; onBack(): void;
}) {
  const [discovery, setDiscovery] = useState<Discovery | null>(null);
  const [error, setError] = useState("");
  const [onCloud, setOnCloud] = useState(false);
  const [reload, setReload] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false);
  const live = useRef(false);
  useEffect(() => {
    live.current = true;
    const controller = new AbortController();
    transport.get(WORKSPACE_HOST_PATH, { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) setDiscovery(OwnedWorkspaceHostResponseSchema.parse(value));
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) {
        console.warn("[host-computer] discovery failed", cause instanceof Error ? cause.name : "UnknownError");
        setError("Could not check which computer hosts your workspace.");
      }
    });
    return () => { live.current = false; controller.abort(); };
  }, [transport, reload]);
  const host = discovery?.host;
  const target = computers.find(computer => computer.machineId === selected && computer.status === "online");

  async function elect() {
    if (!target || !transport.put || !discovery || host || submitting.current) return;
    submitting.current = true;
    setSaving(true);
    try {
      const result = OwnedWorkspaceHostResponseSchema.parse(await transport.put(WORKSPACE_HOST_PATH, { machineId: target.machineId }));
      if (result.host?.machineId !== target.machineId) throw new Error("Election was not confirmed");
      if (live.current) { setDiscovery(result); setError(""); }
    } catch (cause: unknown) {
      console.warn("[host-computer] election failed", cause instanceof Error ? cause.name : "UnknownError");
      if (live.current) {
        setDiscovery(null);
        if (cause instanceof Error && "httpStatus" in cause && cause.httpStatus === 409
          && "detail" in cause && cause.detail === "workspace_on_cloud") {
          setOnCloud(true);
          setError("Your workspace lives on your Matrix cloud computer. Moving it to another computer is not available yet.");
        } else {
          setError("Could not confirm the change. Check your current host before trying again.");
        }
      }
    } finally {
      submitting.current = false;
      if (live.current) { setSelected(null); setSaving(false); }
    }
  }

  return <section aria-label="Host computer" className="flex w-full max-w-[720px] flex-col gap-5">
    <div>
      <button type="button" className="text-xs text-muted-foreground hover:underline" onClick={onBack} disabled={saving}>Settings / Computers</button><span className="text-xs text-muted-foreground"> / Host</span>
      <h2 className="mt-1 text-xl font-semibold">Host computer</h2>
      <p className="mt-1 text-sm text-muted-foreground">One of your computers runs Matrix for the rest.</p>
    </div>
    <div>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-base font-semibold">Choose the host</h3>
        <InfoTip label="About the host computer">Keep the host on so your other devices can reach your files and database.</InfoTip>
      </div>
      <p className="mb-2 text-sm text-muted-foreground">Runs chats, schedules and your database.</p>
      {error && <div role="alert">{error} {!onCloud && <Button size="sm" variant="outline" onClick={() => { setError(""); setReload(value => value + 1); }}>Check again</Button>}</div>}
      {!discovery && !error && <p role="status">Checking your host…</p>}
      {discovery && <>
        {computers.length > 0 && <ul aria-label="Host computers" className="divide-y divide-border overflow-hidden rounded-xl border border-border">
          {computers.map(computer => {
            const current = computer.machineId === host?.machineId;
            const availability = current ? host.status : computer.status;
            const offline = availability === "offline";
            const connection = offline ? "offline" : availability === "online" ? "connected" : "reconnecting";
            return <li key={computer.machineId} className={'flex min-h-14 items-center gap-3 px-4 py-2 ' + (current ? 'bg-muted ' : '') + (offline ? 'text-muted-foreground' : '')}>
              <MachineChip name={computer.name} kind="owned" connection={connection} iconOnly />
              <div className="min-w-0 flex-1"><div className="break-words text-sm font-medium">{computer.name}</div>
                <div className="text-xs text-muted-foreground">{[computer.os, computer.arch, computer.lastSeenAt && ownedComputerLastSeenLabel(computer.lastSeenAt, now)].filter(Boolean).join(" · ")}</div>
              </div>
              {offline && <span className="text-xs">Offline</span>}
              {current && <Pill tone="done">Host</Pill>}
              {!host && computer.status === "online" && transport.put && (
                <Button tone="studio" variant="outline" size="sm" aria-label={'Make ' + computer.name + ' host'} onClick={() => setSelected(computer.machineId)}>Make host</Button>
              )}
            </li>;
          })}
        </ul>}
        {host && !computers.some(computer => computer.machineId === host.machineId) && <p role="status">Your workspace is on {host.name}.</p>}
        {!host && !computers.length && <p>Connect an online computer to host your workspace.</p>}
        {!host && !transport.put && transport.hostSetupHref && <a className="text-sm underline" href={transport.hostSetupHref}>Sign in to choose your host</a>}
        {host && <p className="mt-4 text-sm text-muted-foreground">This computer keeps your files and database. Moving your workspace to another computer is not available yet.</p>}
      </>}
    </div>
    <Dialog tone="studio" open={Boolean(target)} onClose={() => { if (!saving) setSelected(null); }} aria-label="Confirm host computer">
      <DialogTitle>Use {target?.name} as your host?</DialogTitle>
      <p className="text-sm">Your files, chats and schedules will live on this computer. Keep it on to connect from other devices.</p>
      <DialogFooter>
        <Button tone="studio" size="sm" variant="secondary" disabled={saving} onClick={() => setSelected(null)}>Cancel</Button>
        <Button tone="studio" size="sm" variant="primary" disabled={saving} onClick={elect}>Use this computer</Button>
      </DialogFooter>
    </Dialog>
  </section>;
}
