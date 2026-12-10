import { Command, Server } from "lucide-react";
import { forwardRef, useMemo, useRef, useState, type ReactNode } from "react";
import { withThisMac } from "@/features/terminals/local";
import { ComputersPopover } from "./ComputersPopover";
import type { StatusItem, StatusItemDefinition } from "@/platform/feature";
import { useClient } from "@/platform/client";
import { IS_MAC, formatKeys } from "@/platform/keys";
import { registry } from "@/platform/registry";
import { shellContext } from "@/platform/shell-context";
import { useComputers } from "@/platform/use-computers";
import { useWorkspace } from "@/platform/workspace";
import { Icon, Spinner } from "@matrix-os/studio-ui";

/**
 * Studio/Status bar (3088:39504): computers health, branch, work in flight, ports,
 * spend, palette. Shell owns computers/reconnecting/⌘K; features add the rest.
 */
export function StatusBar() {
  const { computers: inventory } = useComputers();
  // The same list the sidebar shows: the desktop app adds This Mac when the inventory lacks it.
  const computers = useMemo(() => withThisMac(inventory), [inventory]);
  const openPalette = useWorkspace((state) => state.setPaletteOpen);
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const reachable = computers.filter((computer) => computer.health !== "offline").length;
  const reconnecting = computers.filter((computer) => computer.health === "reconnecting").length;
  const left = registry.statusItems.filter((item) => item.side === "left");
  const right = registry.statusItems.filter((item) => item.side === "right");
  return (
    <footer className="flex h-6 shrink-0 items-center gap-0.5 bg-surface-chrome px-2" aria-label="Status">
      <StatusButton
        ref={anchor}
        icon={<Icon icon={Server} size={12} className={reachable > 0 ? "text-status-done" : "text-status-idle"} />}
        label={`${computers.length} ${computers.length === 1 ? "computer" : "computers"}`}
        title="Computers"
        onClick={() => setOpen((value) => !value)}
      />
      <ComputersPopover anchor={anchor} open={open} onClose={() => setOpen(false)} computers={computers} />
      {reconnecting > 0 ? <StatusButton icon={<Spinner size={12} />} label={`${reconnecting} reconnecting`} onClick={() => setOpen(true)} /> : null}
      {left.map((item) => <FeatureStatus key={item.id} definition={item} />)}
      <div className="min-w-px flex-1" />
      {right.map((item) => <FeatureStatus key={item.id} definition={item} />)}
      {/* Figma draws "⌘ ⌘K"; off macOS the ⌘ mark would be wrong, so only "Ctrl+K" shows. */}
      <StatusButton icon={IS_MAC ? <Icon icon={Command} size={12} className="text-text-muted" /> : undefined} label={formatKeys("mod+k", IS_MAC)} title="All commands" onClick={() => openPalette(true)} />
    </footer>
  );
}

function FeatureStatus({ definition }: { definition: StatusItemDefinition }) {
  const client = useClient();
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const item: StatusItem | null = definition.useItem();
  if (!item) return null;
  const Popover = item.popover;
  if (Popover) {
    return (
      <>
        <StatusButton ref={anchor} icon={item.icon} label={item.label} title={item.title} onClick={() => setOpen((value) => !value)} />
        <Popover anchor={anchor} open={open} onClose={() => setOpen(false)} />
      </>
    );
  }
  return <StatusButton icon={item.icon} label={item.label} title={item.title} onClick={item.onClick ? () => item.onClick!(shellContext(client)) : undefined} />;
}

const StatusButton = forwardRef<HTMLButtonElement, { icon?: ReactNode; label: string; title?: string | undefined; onClick?: (() => void) | undefined }>(function StatusButton({ icon, label, title, onClick }, ref) {
  const content = (
    <>
      {icon ? <span className="flex size-3 shrink-0 items-center justify-center">{icon}</span> : null}
      <span className="type-caption whitespace-nowrap text-text-muted">{label}</span>
    </>
  );
  const box = "flex h-6 shrink-0 items-center gap-[5px] rounded-sm px-1.5";
  if (!onClick) return <div className={box} title={title}>{content}</div>;
  return <button ref={ref} type="button" title={title ?? label} onClick={onClick} className={`${box} hover:bg-sidebar-hover`}>{content}</button>;
});
