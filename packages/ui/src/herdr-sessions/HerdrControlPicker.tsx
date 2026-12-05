import { useEffect, useState } from "react";
import { HERDR_TERMINAL_WORKSPACE_ID, HerdrSessionIdSchema, TERMINAL_CONTROL_COMMAND } from "@matrix-os/contracts/herdr-terminals";
import { desktopLinkWorkspaceId, type DesktopLinkMachine } from "@matrix-os/contracts/desktop-link";
import type { CanonicalChatMessagePart, CanonicalChatResourceReference } from "@matrix-os/contracts";
import { Button } from "../Button.js";
import { Input } from "../Input.js";
import { loadDesktopMachines, loadDesktopTerminals } from "../desktop-link/desktop-link-client.js";
import { loadHerdrSessions, type HerdrSession, type HerdrSessionsRequest } from "./herdr-sessions-client.js";

export function herdrControlParts(target: CanonicalChatResourceReference): CanonicalChatMessagePart[] {
  return [{ type: "invocation_reference", invocation: TERMINAL_CONTROL_COMMAND }, { type: "resource_reference", resource: target }];
}

const PAGE_SIZE = 5;

function desktopDisplayName(entry: DesktopLinkMachine, machines: DesktopLinkMachine[], gatewayName: string, directMachines: string[]) {
  const ambiguousDesktop = entry.name === gatewayName || machines.some(other => other.deviceId !== entry.deviceId && other.name === entry.name);
  const name = ambiguousDesktop ? `${entry.name} · ${entry.deviceId.slice(0, 8)}` : entry.name;
  return directMachines.includes(entry.name) ? `${name} · Paired desktop` : name;
}
type PickerProps = {
  request: HerdrSessionsRequest;
  requestedTarget?: string;
  computerName?: string;
  onSelect(target: CanonicalChatResourceReference, address: string): void;
  onCancel(): void;
};

/** Only an explicit choice produces a terminal grant. A name or address in the prompt is a filter. */
export function HerdrControlPicker({ request, onSelect, onCancel, requestedTarget, computerName }: PickerProps) {
  const [catalog, setCatalog] = useState<{ request: HerdrSessionsRequest; machines: DesktopLinkMachine[] | null } | null>(null);
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [selected, setSelected] = useState<{ request: HerdrSessionsRequest; deviceId?: string; machine?: string } | null>(null);
  const [gateway, setGateway] = useState<{ request: HerdrSessionsRequest; refresh: number; sessions: HerdrSession[] | null } | null>(null);
  const [gatewayRefresh, setGatewayRefresh] = useState(0);
  const retryGateway = () => setGatewayRefresh(value => value + 1);
  const currentCatalog = catalog?.request === request ? catalog : null;
  const machines = currentCatalog?.machines ?? [];
  const catalogFailed = currentCatalog?.machines === null;
  const requestedDesktop = /^desktop:([0-9a-f]{64})\/(?:machine:([a-z0-9][a-z0-9._-]{0,31})\/)?(t[0-9]{1,6}[a-z]{0,2})$/.exec(requestedTarget ?? "");
  const requestedMachine = /^(?:machine:|herdr:)([a-z0-9][a-z0-9._-]{0,31})\/(t[0-9]{1,6}[a-z]{0,2})$/.exec(requestedTarget ?? "");
  const requestedDeviceId = requestedDesktop?.[1];
  const currentSelection = selected?.request === request ? selected : null;
  const deviceId = requestedDeviceId ?? currentSelection?.deviceId ?? null;
  const remoteMachine = requestedMachine?.[1] ?? currentSelection?.machine;
  const gatewayCatalog = gateway?.request === request ? gateway : null;
  const gatewaySessions = gatewayCatalog?.refresh === gatewayRefresh ? gatewayCatalog.sessions : null;
  const directMachines = [...new Set(gatewayCatalog?.sessions?.flatMap(session => session.machine ? [session.machine] : []))];
  const machine = machines.find(entry => entry.deviceId === deviceId);
  const gatewayName = computerName || "This computer";
  const selectedName = machine ? desktopDisplayName(machine, machines, gatewayName, directMachines) : computerName;
  useEffect(() => {
    if (requestedTarget && !requestedDeviceId) return;
    let current = true;
    void loadDesktopMachines(request, { reportFailure: true }).then(result => {
      if (current) setCatalog({ request, machines: result.machines });
    }).catch((error: unknown) => {
      console.warn("[herdr] Desktop list unavailable", error instanceof Error ? error.name : "UnknownError");
      if (current) setCatalog({ request, machines: null });
    });
    return () => { current = false; };
  }, [request, requestedTarget, requestedDeviceId, catalogAttempt]);
  useEffect(() => {
    if (requestedDeviceId) return;
    let current = true;
    const load = () => void loadHerdrSessions(async (path, init) => {
      const response = await request(`${path}?view=chat-control`, init);
      if (response.status >= 500) throw new Error("Terminal inventory service unavailable");
      return response;
    }).then(list => {
      if (current) setGateway({ request, refresh: gatewayRefresh, sessions: list.available ? list.sessions.filter(row => row.revision) : [] });
    }).catch((error: unknown) => {
      console.warn("[terminal-control] Gateway list unavailable", error instanceof Error ? error.name : "UnknownError");
      if (current) setGateway({ request, refresh: gatewayRefresh, sessions: null });
    });
    const timer = requestedTarget ? setTimeout(load, 180) : undefined;
    if (!requestedTarget) load();
    return () => { current = false; clearTimeout(timer); };
  }, [request, requestedTarget, requestedDeviceId, gatewayRefresh]);
  return <section aria-label="Choose a terminal" className="space-y-2 rounded-lg border p-3 text-sm">
    <p>Choose the terminal this message can read, type into, and interrupt.</p>
    {!requestedTarget && (machines.length > 0 || directMachines.length > 0) && <div role="group" aria-label="Computers" className="flex flex-wrap gap-1">
      <Button type="button" size="sm" variant="secondary" aria-pressed={!deviceId && !remoteMachine}
        onClick={() => {
          if (deviceId || remoteMachine) setGatewayRefresh(value => value + 1);
          setSelected(null);
        }}>{gatewayName}</Button>
      {directMachines.map(name => <Button key={name} type="button" size="sm" variant="secondary"
        aria-pressed={remoteMachine === name} onClick={() => setSelected({ request, machine: name })}>{
          name === gatewayName || machines.some(entry => entry.name === name) ? `${name} · Direct connection` : name
        }</Button>)}
      {machines.map(entry => <Button type="button" size="sm" variant="secondary" key={entry.deviceId}
        aria-pressed={deviceId === entry.deviceId} disabled={entry.state !== "online"}
        onClick={() => setSelected({ request, deviceId: entry.deviceId })}>{desktopDisplayName(entry, machines, gatewayName, directMachines)}{entry.state === "offline" ? " (offline)" : ""}</Button>)}
    </div>}
    {catalogFailed && <div className="flex items-center gap-2">
      <p role="status">Unable to load paired computers.</p>
      <Button type="button" size="sm" variant="secondary" onClick={() => {
        setCatalog(null);
        setCatalogAttempt(value => value + 1);
      }}>Retry computers</Button>
    </div>}
    {deviceId && !currentCatalog ? <p role="status">Finding computer…</p> : deviceId && catalogFailed ? null : deviceId && machine?.state !== "online" ? <p role="status">Computer unavailable.</p> :
      <TerminalChoices key={JSON.stringify([deviceId, machine?.revision, remoteMachine, requestedTarget])} request={request}
        requestedTarget={requestedDesktop?.[3] ?? requestedMachine?.[2] ?? requestedTarget}
        requestedEnrolledMachine={requestedDesktop?.[2]}
        computerName={selectedName} deviceId={deviceId} remoteMachine={remoteMachine} gatewaySessions={gatewaySessions}
        gatewayFailed={gatewayCatalog?.refresh === gatewayRefresh && gatewayCatalog.sessions === null} retryGateway={retryGateway} onSelect={onSelect} />}
    <Button type="button" variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
  </section>;
}

function TerminalChoices({ request, requestedTarget, computerName, deviceId, remoteMachine, requestedEnrolledMachine, gatewaySessions, gatewayFailed, retryGateway, onSelect }:
  Omit<PickerProps, "onCancel"> & {
    deviceId: string | null;
    remoteMachine?: string;
    requestedEnrolledMachine?: string;
    gatewaySessions: HerdrSession[] | null;
    gatewayFailed: boolean;
    retryGateway(): void;
  }) {
  const [inventory, setInventory] = useState<{ request: HerdrSessionsRequest; sessions: HerdrSession[] | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [selectedEnrolledMachine, setSelectedEnrolledMachine] = useState<string>();
  const enrolledMachine = requestedEnrolledMachine ?? selectedEnrolledMachine;
  const allSessions = deviceId ? (inventory?.request === request ? inventory.sessions : null) : gatewaySessions;
  const sessions = allSessions?.filter(row => row.machine === (deviceId ? enrolledMachine : remoteMachine));
  const workspaceId = deviceId ? desktopLinkWorkspaceId(deviceId) : HERDR_TERMINAL_WORKSPACE_ID;
  useEffect(() => {
    if (!deviceId) return;
    let current = true;
    const refresh = () => void loadDesktopTerminals(request, deviceId, "chat-control").then(list => {
      if (current) setInventory({ request, sessions: list.sessions.filter(row => row.revision) });
    }).catch((error: unknown) => {
      console.warn("[herdr] Chat terminal list unavailable", error instanceof Error ? error.name : "UnknownError");
      if (current) setInventory({ request, sessions: null });
    });
    const timer = requestedTarget ? setTimeout(refresh, 180) : undefined;
    if (!requestedTarget) refresh();
    return () => { current = false; clearTimeout(timer); };
  }, [request, requestedTarget, workspaceId, deviceId, attempt]);
  const addressLabel = enrolledMachine ?? remoteMachine ?? (deviceId ? computerName : "gateway");
  if (!sessions && !(deviceId ? inventory?.request === request : gatewayFailed)) {
    return <p role="status">Loading terminals…</p>;
  }
  if (!sessions) return <div className="flex items-center gap-2">
    <p role="status">{requestedTarget
      ? `${addressLabel}/${requestedTarget} is unavailable. Ask Chat to list terminals again.`
      : "Unable to load terminals."}</p>
    <Button type="button" size="sm" variant="secondary" onClick={() => {
      if (deviceId) {
        setInventory(null);
        setAttempt(value => value + 1);
      } else retryGateway();
    }}>Retry</Button>
  </div>;
  const enrolledMachines = deviceId && !requestedTarget
    ? [...new Set(allSessions?.flatMap(row => row.machine ? [row.machine] : []))]
    : [];
  const selectEnrolledMachine = (name?: string) => {
    setSelectedEnrolledMachine(name);
    setQuery("");
    setPage(0);
  };
  const byId = requestedTarget && HerdrSessionIdSchema.safeParse(requestedTarget).success;
  const search = (requestedTarget ?? query).trim().toLowerCase();
  const matches = sessions.filter(row => requestedTarget
    ? (byId ? row.id === requestedTarget : row.title.toLowerCase() === search)
    : row.title.toLowerCase().includes(search) || row.id.includes(search));
  const start = page * PAGE_SIZE;
  const addressFor = (id: string) => {
    if (deviceId && enrolledMachine) return `desktop:${deviceId}/machine:${enrolledMachine}/${id}`;
    return remoteMachine ? `machine:${remoteMachine}/${id}` : `${computerName || "gateway"}/${id}`;
  };
  return <>
    {enrolledMachines.length > 0 && <div role="group" aria-label="Machines reachable from this desktop" className="flex flex-wrap gap-1">
      <Button type="button" size="sm" variant="secondary" aria-pressed={!enrolledMachine}
        onClick={() => selectEnrolledMachine()}>Local terminals</Button>
      {enrolledMachines.map(name => <Button key={name} type="button" size="sm" variant="secondary"
        aria-pressed={enrolledMachine === name} onClick={() => selectEnrolledMachine(name)}>{name}</Button>)}
    </div>}
    {!requestedTarget && <Input aria-label="Find terminal" placeholder="Find a terminal by name or ID" value={query} onChange={event => {
      setQuery(event.target.value); setPage(0);
    }} />}
    {!matches.length || (byId && matches.length !== 1) ? <p role="status">{requestedTarget
      ? `${addressLabel}/${requestedTarget} is unavailable. Ask Chat to list terminals again.` : "No matching terminals."}</p> :
      <div className="flex flex-wrap gap-1">{matches.slice(start, start + PAGE_SIZE).map(row => <Button key={row.tabId}
        type="button" variant="secondary" size="sm" onClick={() => onSelect({
          kind: "terminal_session", id: `${workspaceId}:${row.tabId}`, label: row.title, revision: row.revision,
        }, addressFor(row.id))}>{requestedTarget ? `Use ${row.title} (${addressLabel}/${row.id})` : `${row.title} (${row.id})`}</Button>)}</div>}
    {matches.length > PAGE_SIZE && <div className="flex items-center gap-2">
      <Button type="button" variant="ghost" size="sm" disabled={!page} onClick={() => setPage(page - 1)}>Previous</Button>
      <span>{start + 1}–{Math.min(start + PAGE_SIZE, matches.length)} of {matches.length}</span>
      <Button type="button" variant="ghost" size="sm" disabled={start + PAGE_SIZE >= matches.length} onClick={() => setPage(page + 1)}>Next</Button>
    </div>}
  </>;
}
