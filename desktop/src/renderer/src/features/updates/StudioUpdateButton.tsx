import * as Popover from "@radix-ui/react-popover";
import { useEffect, useState } from "react";
import { Activity, Download, X } from "lucide-react";
import { Button } from "@matrix-os/ui";
import { IconButton, InfoTip } from "@matrix-os/ui/studio";
import type { ApiClient } from "../../lib/api";
import { invoke } from "../../lib/operator";
import { useDesktopUpdate } from "../../stores/desktop-update";
import { useRendererOverlayLease } from "../desktop-shell/use-renderer-overlay-lease";
import { readUpdateInventory } from "./studio-update-inventory";

function Row({ label, status, connected }: { label: string; status: string; connected?: boolean }) {
  return <li className="flex items-center justify-between gap-4 px-3 py-2">
    <span className="flex min-w-0 items-center gap-2">{connected !== undefined && <i aria-hidden className="st-dot" data-state={connected ? "connected" : "unavailable"} />}<span className="break-words">{label}</span></span><span className="shrink-0 text-xs opacity-70">{status}</span>
  </li>;
}

/** Figma 93.3. All progress comes from the staged update or an observed computer. */
export function StudioUpdateButton({ activeAgents, api }: { activeAgents: number | null; api?: ApiClient | null }) {
  const snapshot = useDesktopUpdate(state => state.snapshot);
  const installing = useDesktopUpdate(state => state.installing);
  const install = useDesktopUpdate(state => state.install);
  const [open, setOpen] = useState(false);
  const [visible, setVisible] = useState(false);
  const [inventory, setInventory] = useState<Awaited<ReturnType<typeof readUpdateInventory>>>();
  const available = snapshot.status === "ready" || snapshot.status === "downloading";
  useRendererOverlayLease(open && available);
  useEffect(() => {
    if (!available) { setOpen(false); return; }
    if (!open) return;
    const controller = new AbortController();
    void invoke("embed:suspend-all", {}).then(result => {
      if (!controller.signal.aborted) {
        if (result.ok) setVisible(true);
        else setOpen(false);
      }
    }).catch((error: unknown) => {
      console.warn("[update-progress] embed suspension failed", error instanceof Error ? error.name : "UnknownError");
      if (!controller.signal.aborted) setOpen(false);
    });
    if (api) void readUpdateInventory(api, controller.signal).then(result => {
      if (!controller.signal.aborted) setInventory(result);
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) console.warn("[update-progress] inventory unavailable", error instanceof Error ? error.name : "UnknownError");
    });
    return () => { controller.abort(); setVisible(false); setInventory(undefined); };
  }, [open, available, api]);
  if (!available) return null;
  const appStatus = installing ? "Preparing restart" : snapshot.status === "ready" ? "Restart when ready"
    : snapshot.progress === undefined ? "Downloading" : 'Downloading ' + Math.round(snapshot.progress) + '%';
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Popover.Trigger asChild><IconButton icon={Download} label="View update progress" /></Popover.Trigger>
    {visible && <Popover.Portal><Popover.Content side="bottom" align="end" sideOffset={8} aria-label="Update progress"
      className="st-root st-menu max-h-[min(80vh,600px)] overflow-y-auto w-[min(360px,calc(100vw-24px))] space-y-3 p-3 text-sm">
      <header className="flex items-center gap-2"><Download size={15} aria-hidden />
        <strong>Updating Matrix</strong><span className="st-row-meta">{snapshot.version}</span>
        <span className="st-section-header-spacer" /><Popover.Close asChild><IconButton icon={X} label="Close update progress" /></Popover.Close>
      </header>
      {activeAgents !== null && activeAgents > 0 && <p className="flex items-center gap-2 rounded-md px-2 py-1" style={{ background: "var(--studio-tint-info)", color: "var(--studio-tint-text-info)" }} role="status">
        <Activity aria-hidden size={14} />{activeAgents === 1 ? "1 terminal agent keeps running" : activeAgents + " terminal agents keep running"}
      </p>}
      <ul className="divide-y divide-border rounded-lg border border-border">
        {inventory?.host && <Row label={'Host · ' + inventory.host.name} connected={inventory.host.status === "online"} status={inventory.host.status === "online" ? "Online" : "Offline"} />}
        {inventory?.nodes?.map(node => <Row key={node.id} label={'matrix-node · ' + node.displayName} status={'Reported ' + node.agentVersion} />)}
        {activeAgents !== null && <Row label="Terminal engine" connected status="Connected" />}
        <Row label="Desktop app" status={appStatus} />
      </ul>
      <footer className="flex items-center gap-2">
        <InfoTip label="About restarting Matrix">Restarting the desktop app reconnects it to the terminal engine. Your terminal agents keep running there.</InfoTip>
        <span className="st-section-header-spacer" /><Popover.Close asChild><Button tone="studio" variant="ghost" size="sm">Later</Button></Popover.Close>
        {snapshot.status === "ready" && <Button tone="studio" size="sm" disabled={installing} onClick={() => void install()}>Restart app</Button>}
      </footer>
    </Popover.Content></Popover.Portal>}
  </Popover.Root>;
}
