import { Command, Server } from "lucide-react";
import type { ReactNode } from "react";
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
  const { computers } = useComputers();
  const setRail = useWorkspace((state) => state.setRail);
  const openPalette = useWorkspace((state) => state.setPaletteOpen);
  const reachable = computers.filter((computer) => computer.health !== "offline").length;
  const reconnecting = computers.filter((computer) => computer.health === "reconnecting").length;
  const left = registry.statusItems.filter((item) => item.side === "left");
  const right = registry.statusItems.filter((item) => item.side === "right");
  const manage = () => setRail(registry.features.some((feature) => feature.id === "computers") ? "computers" : "studio");
  return (
    <footer className="flex h-6 shrink-0 items-center gap-0.5 bg-surface-chrome px-2" aria-label="Status">
      <StatusButton
        icon={<Icon icon={Server} size={12} className={reachable > 0 ? "text-status-done" : "text-status-idle"} />}
        label={`${reachable} ${reachable === 1 ? "computer" : "computers"}`}
        title="Manage computers"
        onClick={manage}
      />
      {reconnecting > 0 ? <StatusButton icon={<Spinner size={12} />} label={`${reconnecting} reconnecting`} onClick={manage} /> : null}
      {left.map((item) => <FeatureStatus key={item.id} definition={item} />)}
      <div className="min-w-px flex-1" />
      {right.map((item) => <FeatureStatus key={item.id} definition={item} />)}
      <StatusButton icon={<Icon icon={Command} size={12} className="text-text-muted" />} label={formatKeys("mod+k", IS_MAC)} title="All commands" onClick={() => openPalette(true)} />
    </footer>
  );
}

function FeatureStatus({ definition }: { definition: StatusItemDefinition }) {
  const client = useClient();
  const item: StatusItem | null = definition.useItem();
  if (!item) return null;
  return <StatusButton icon={item.icon} label={item.label} title={item.title} onClick={item.onClick ? () => item.onClick!(shellContext(client)) : undefined} />;
}

function StatusButton({ icon, label, title, onClick }: { icon?: ReactNode; label: string; title?: string | undefined; onClick?: (() => void) | undefined }) {
  const content = (
    <>
      {icon ? <span className="flex size-3 shrink-0 items-center justify-center">{icon}</span> : null}
      <span className="type-caption whitespace-nowrap text-text-muted">{label}</span>
    </>
  );
  const box = "flex h-6 shrink-0 items-center gap-[5px] rounded-sm px-1.5";
  if (!onClick) return <div className={box} title={title}>{content}</div>;
  return <button type="button" title={title ?? label} onClick={onClick} className={`${box} hover:bg-sidebar-hover`}>{content}</button>;
}
