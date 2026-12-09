import { useCallback, useEffect, useRef, useState } from "react";
import type { ComputerClient } from "@matrix-os/client";
import { OS_VIEW_PLACEABLE_BUILTIN_APPS } from "@matrix-os/contracts";
import { AppWindow, File, Monitor } from "lucide-react";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { SectionError, SectionLoading } from "../studio-section/SectionStates.js";
import type { TeamEmployeeRecordComputer } from "./TeamEmployeePanel.js";

type Employees = ComputerClient["rabbits"]["employees"];
type Desktop = Awaited<ReturnType<Employees["desktop"]["watch"]>>;
type Lease = Awaited<ReturnType<Employees["desktop"]["takeControl"]>>;

/** 15.3 (3081:31110). This renderer only receives desktop geometry and titles. */
export function EmployeeDesktop({ source, employee, rabbitId, computerId, onLeave }: {
  source: TeamEmployeeRecordComputer; employee: string; rabbitId: string; computerId: string; onLeave(): void;
}) {
  const { organizationId } = source;
  const records = source.client.computer(source.slot).rabbits.employees;
  const [desktop, setDesktop] = useState<Desktop | null>(null);
  const [failed, setFailed] = useState(false);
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
    async function refresh() {
      const subject = { organizationId, rabbitId };
      try {
        const binding = await records.computer.resolve(subject, options);
        if (!binding.slot || binding.computerId !== computerId) throw new Error("Assignment changed");
        const ref = { ...subject, computerId };
        const frame = binding.development ? await records.desktop.watch(ref, options)
          : await source.client.computer(binding.slot).rabbits.employees.desktop.read(ref, options);
        if (frame.computerId !== computerId) throw new Error("Destination changed");
        if (!controller.signal.aborted) { setDesktop(frame); setFailed(false); }
      } catch (error: unknown) {
        if (!controller.signal.aborted) {
          console.warn("[team] desktop unavailable", error instanceof Error ? error.name : "UnknownError");
          setDesktop(null); setFailed(true);
        }
      }
      if (!controller.signal.aborted) timer = setTimeout(refresh, 5000);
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
    const next = await records.desktop.takeControl(ref);
    if (!mounted.current) { await release(next); return; }
    held.current = next; setLease(next);
  });
  const move = (path: string, x: number, y: number) => action(async () => {
    if (!held.current || !desktop) return;
    const next = await records.desktop.move({ ...ref, leaseId: held.current.leaseId, revision: desktop.revision, icon: path,
      x: Math.max(0, Math.min(16384, x)), y: Math.max(0, Math.min(16384, y)) });
    if (mounted.current) setDesktop(next);
  });
  const label = (path: string) => desktop?.apps.find(app => app.path === path)?.title
    ?? OS_VIEW_PLACEABLE_BUILTIN_APPS.find(app => app.path === path)?.name ?? path;
  return <section className="employee-desktop ph-no-capture" aria-label={`${employee}'s desktop`}>
    <header className="employee-desktop-banner">
      <Monitor aria-hidden size={18} /><div><strong>You are in {employee}’s computer</strong>
        <p>{computerId.replace(/^computer:/, "")} · {lease ? "Employee paused" : `${employee} keeps working`}</p></div>
      <Pill>{lease ? "In control" : "View only"}</Pill>
      {desktop?.canControl && !lease && <Button tone="studio" size="sm" disabled={busy} onClick={control}>Take control</Button>}
      <Button tone="studio" size="sm" variant="outline" disabled={busy} onClick={leave}>Leave</Button>
    </header>
    {message && <p role="status">{message}</p>}
    {failed ? <SectionError title="Desktop unavailable" onRetry={() => setAttempt(n => n + 1)} /> : !desktop ?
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
          {desktop.icons.map(icon => <div key={icon.path} className="employee-desktop-icon" style={{ left: icon.x, top: icon.y }}
            tabIndex={lease ? 0 : undefined} draggable={!!lease}
            onDragStart={lease ? e => e.dataTransfer.setData("application/x-matrix-desktop-icon", icon.path) : undefined}
            onKeyDown={lease ? e => {
              const delta = { ArrowLeft: [-16,0], ArrowRight: [16,0], ArrowUp: [0,-16], ArrowDown: [0,16] }[e.key];
              if (delta) { e.preventDefault(); void move(icon.path, icon.x + delta[0]!, icon.y + delta[1]!); }
            } : undefined}><File aria-hidden size={24} /><span>{label(icon.path)}</span></div>)}
          {desktop.windows.filter(w => desktop.apps.some(app => app.path === w.path && app.state === "open")).map(w =>
            <div className="employee-desktop-window" key={w.path} style={{ left: w.x, top: w.y, width: w.width, height: w.height }}>
              <AppWindow aria-hidden size={16} /> {label(w.path)}</div>)}
        </div>
      </div>}
  </section>;
}
