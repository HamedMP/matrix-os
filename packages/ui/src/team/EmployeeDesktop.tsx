import { useCallback, useEffect, useRef, useState } from "react";
import { MatrixClientError, type ComputerClient } from "@matrix-os/client";
import { osViewBundledIconUrlForPath, OS_VIEW_PLACEABLE_BUILTIN_APPS } from "@matrix-os/contracts";
import { AppWindow, File, Monitor } from "lucide-react";
import { Dialog } from "../Dialog.js";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { SectionError, SectionLoading, SectionStaleBanner } from "../studio-section/SectionStates.js";
import type { TeamEmployeeRecordComputer } from "./TeamEmployeePanel.js";

type Employees = ComputerClient["rabbits"]["employees"];
type Desktop = Awaited<ReturnType<Employees["desktop"]["watch"]>>;
type Lease = Awaited<ReturnType<Employees["desktop"]["takeControl"]>>;

const arrowMoves: Readonly<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16],
};

/** 15.3 (3081:31110). This renderer only receives desktop geometry and titles. */
export function EmployeeDesktop({ source, employee, rabbitId, computerId, onLeave }: {
  source: TeamEmployeeRecordComputer; employee: string; rabbitId: string; computerId: string; onLeave(): void;
}) {
  const { organizationId, bundledIconForPath = osViewBundledIconUrlForPath } = source;
  const records = source.client.computer(source.slot).rabbits.employees;
  const [desktop, setDesktop] = useState<Desktop | null>(null);
  const [stale, setStale] = useState(false);
  const [failed, setFailed] = useState(false);
  const [movement, setMovement] = useState("");
  const [message, setMessage] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [lease, setLease] = useState<Lease | null>(null);
  const held = useRef<Lease | null>(null);
  const mounted = useRef(false);
  const release = useCallback(async (token: Lease) => records.desktop.leave({ organizationId, rabbitId, computerId, leaseId: token.leaseId }),
    [records, organizationId, rabbitId, computerId]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const token = held.current;
      held.current = null;
      if (token) void release(token).catch(error => console.warn("[team] desktop release unavailable", error instanceof Error ? error.name : "UnknownError"));
    };
  }, [release]);

  useEffect(() => {
    if (!lease) return;
    const timer = setTimeout(() => {
      held.current = null;
      setLease(null);
      setMessage("Control expired. You are viewing the desktop.");
    }, Math.max(0, Date.parse(lease.expiresAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [lease]);

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    let timer: ReturnType<typeof setTimeout>;
    let delay = 5000;
    async function refresh() {
      const subject = { organizationId, rabbitId };
      try {
        const binding = await records.computer.resolve(subject, options);
        if (!binding.slot || binding.computerId !== computerId) throw new Error("Assignment changed");
        const ref = { ...subject, computerId };
        const frame = binding.development ? await records.desktop.watch(ref, options)
          : await source.client.computer(binding.slot).rabbits.employees.desktop.read({ ...ref, ownerId: binding.ownerId, ...(binding.machineId ? { machineId: binding.machineId } : {}) }, options);
        if (frame.computerId !== computerId) throw new Error("Destination changed");
        if (!controller.signal.aborted) { setDesktop({ ...frame, canControl: frame.canControl && binding.canTakeControl }); setFailed(false); setStale(false); delay = 5000; }
      } catch (error: unknown) {
        if (!controller.signal.aborted) {
          console.warn("[team] desktop unavailable", error instanceof Error ? error.name : "UnknownError");
          const temporary = error instanceof MatrixClientError && ["offline", "timeout"].includes(error.code);
          if (!temporary) setDesktop(null);
          setStale(temporary); setFailed(true); delay = Math.min(60_000, delay * 2);
        }
      }
      if (!controller.signal.aborted) timer = setTimeout(refresh, delay);
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [computerId, organizationId, rabbitId, records, source.client, attempt]);

  async function action(run: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setMessage("");
    try { await run(); }
    catch (error: unknown) {
      console.warn("[team] desktop action failed", error instanceof Error ? error.name : "UnknownError");
      if (mounted.current) setMessage("The desktop changed or is unavailable. Try again.");
    } finally { if (mounted.current) setBusy(false); }
  }
  const ref = { organizationId, rabbitId, computerId };
  const leave = () => action(async () => {
    if (held.current) { await release(held.current); held.current = null; }
    onLeave();
  });
  const control = () => action(async () => {
    const next = await records.desktop.takeControl({ ...ref, ...(desktop?.machineId ? { machineId: desktop.machineId } : {}) });
    if (!mounted.current) { await release(next); return; }
    held.current = next; setLease(next);
  });
  const move = (path: string, x: number, y: number) => action(async () => {
    if (!held.current || !desktop || stale) return;
    const left = Math.max(0, Math.min(16384, x));
    const top = Math.max(0, Math.min(16384, y));
    await records.desktop.move({ ...ref, leaseId: held.current.leaseId, revision: desktop.revision, icon: path, x: left, y: top });
    if (mounted.current) { setMovement(`${label(path)} moved to ${left}, ${top}.`); setAttempt(n => n + 1); }
  });
  const label = (path: string) => desktop?.apps.find(app => app.path === path)?.title
    ?? OS_VIEW_PLACEABLE_BUILTIN_APPS.find(app => app.path === path)?.name ?? path;
  return <Dialog open tone="studio" onClose={leave} aria-label={`${employee}’s desktop`} className="employee-desktop ph-no-capture"
    overlayStyle={{ inset: 0, margin: 0, width: "100vw", height: "100dvh", maxWidth: "100vw", maxHeight: "100dvh" }}
    style={{ display: "flex", flexDirection: "column", border: 0, borderRadius: 0, padding: 0, width: "100%", height: "100%", maxWidth: "none", maxHeight: "none" }}>
    <header className="employee-desktop-banner">
      <Monitor aria-hidden size={18} /><div><strong>You are in {employee}’s computer</strong>
        <p>{desktop?.name || `${employee}’s work computer`} · {lease ? "Employee paused" : `${employee} keeps working`}</p></div>
      <Pill>{lease ? "In control" : "View only"}</Pill>
      {desktop?.canControl && !stale && !lease && <Button tone="studio" size="sm" disabled={busy} onClick={control}>Take control</Button>}
      <Button tone="studio" size="sm" variant="outline" disabled={busy} onClick={leave}>Leave</Button>
    </header>
    <span className="employee-desktop-announcement" role="status">{movement}</span>
    {message && <p role="status">{message}</p>}
    {stale && desktop && <SectionStaleBanner text="Connection interrupted. Showing the last desktop update." onRetry={() => setAttempt(n => n + 1)} />}
    {failed && !desktop ? <SectionError title="Desktop unavailable" onRetry={() => setAttempt(n => n + 1)} /> : !desktop ?
      <SectionLoading slow label="Connecting to the desktop" /> :
      <div className="employee-desktop-viewport" aria-label="Desktop layout">
        <div className="employee-desktop-canvas" style={{
          minWidth: Math.max(360, ...desktop.icons.map(i => i.x + 88), ...desktop.windows.map(w => w.x + w.width)),
          minHeight: Math.max(360, ...desktop.icons.map(i => i.y + 80), ...desktop.windows.map(w => w.y + w.height)),
        }} onDragOver={lease ? e => e.preventDefault() : undefined} onDrop={lease ? e => {
          e.preventDefault();
          const icon = e.dataTransfer.getData("application/x-matrix-desktop-icon");
          const bounds = e.currentTarget.getBoundingClientRect();
          if (icon) void move(icon, Math.round(e.clientX - bounds.left), Math.round(e.clientY - bounds.top));
        } : undefined}>
          {desktop.icons.map(icon => {
            const artwork = bundledIconForPath(icon.path);
            return <div key={icon.path} className="employee-desktop-icon" style={{ left: icon.x, top: icon.y }}
            role={lease ? "button" : "group"} aria-roledescription={lease ? "movable desktop icon" : undefined} aria-disabled={lease ? stale : undefined} aria-label={`${label(icon.path)}, position ${icon.x}, ${icon.y}${lease ? ". Use arrow keys to move." : ""}`} tabIndex={lease ? 0 : undefined} draggable={!!lease && !stale}
            onDragStart={lease ? e => e.dataTransfer.setData("application/x-matrix-desktop-icon", icon.path) : undefined}
            onKeyDown={lease ? e => {
              const delta = arrowMoves[e.key];
              if (delta) { e.preventDefault(); void move(icon.path, icon.x + delta[0], icon.y + delta[1]); }
            } : undefined}>{artwork ? <img alt="" draggable={false} width={32} height={32} src={artwork} /> : <File aria-hidden size={28} />}<span>{label(icon.path)}</span></div>;
          })}
          {desktop.windows.filter(w => desktop.apps.some(app => app.path === w.path && app.state === "open")).map(w =>
            <div className="employee-desktop-window" key={w.path} style={{ left: w.x, top: w.y, width: w.width, height: w.height }}>
              <AppWindow aria-hidden size={16} /> {label(w.path)}</div>)}
        </div>
      </div>}
  </Dialog>;
}
