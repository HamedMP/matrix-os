import { Cloud, Laptop, Monitor, Server, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cx, Icon, InfoTip, MachineChip } from "@matrix-os/studio-ui";
import type { CardState, ComputerCard } from "./model";

/**
 * The glyph a computer row leads with: cloud monitor, this device's laptop, a server for SSH and nodes.
 * An offline SSH laptop keeps its server glyph on cards and Settings rows (3f.2, 3g.8); only the
 * sidebar's Computers pane draws it as a drive.
 */
export function computerGlyph(kind: ComputerCard["kind"]): LucideIcon {
  if (kind === "cloud") return Monitor;
  if (kind === "this-mac") return Laptop;
  return Server;
}
export { Cloud };

/** 40px sunken tile with the computer glyph (3f.2 card lead, 3g.8 row lead at 28px). */
export function ComputerTile({ kind, size = 40, dim = false }: { kind: ComputerCard["kind"]; size?: 28 | 40; dim?: boolean }) {
  return (
    <span
      aria-hidden
      className={cx("inline-flex shrink-0 items-center justify-center rounded-md border border-border-default bg-surface-sunken", dim ? "text-text-faint" : "text-text-primary")}
      style={{ width: size, height: size }}
    >
      <Icon icon={computerGlyph(kind)} size={16} />
    </span>
  );
}

const CHIP_LABEL: Record<CardState, string> = { connected: "Connected", reconnecting: "Reconnecting", offline: "Offline" };
/** "● 🖥 Connected" (Studio/Machine chip 3031:700) as the computer's state. */
export function StateChip({ state }: { state: CardState }) {
  return <MachineChip name={CHIP_LABEL[state]} state={state} />;
}

/** A bordered page card (87.x). */
export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={cx("rounded-lg border border-border-default bg-surface-base p-4", className)}>{children}</section>;
}

export function CardTitle({ title, pill, tip }: { title: string; pill?: ReactNode; tip?: string }) {
  return (
    <div className="flex items-center gap-2">
      <h2 className="m-0 text-[14px] leading-5 font-semibold text-text-primary">{title}</h2>
      {pill}
      {tip ? <InfoTip>{tip}</InfoTip> : null}
    </div>
  );
}

/** A hairline chip for facts ("No root", "SHA-256 verified"). */
export function Chip({ children }: { children: ReactNode }) {
  return <span className="type-caption inline-flex h-5 items-center rounded-md border border-border-default px-1.5 text-text-muted">{children}</span>;
}

/** Settings-style page header used by 87.x and 3g.8 when they open as a tab: breadcrumb, title, one line. */
export function PageHeader({ crumbs, title, subtitle, aside }: { crumbs: string[]; title: string; subtitle?: string; aside?: ReactNode }) {
  return (
    <header className="flex items-start gap-4">
      <div className="flex min-w-0 flex-1 flex-col">
        <nav aria-label="Breadcrumb" className="type-caption text-text-muted">{crumbs.join(" / ")}</nav>
        <h1 className="m-0 mt-2 text-[22px] leading-7 font-semibold tracking-[-0.01em] text-text-primary">{title}</h1>
        {subtitle ? <p className="type-body m-0 mt-1.5 text-text-muted">{subtitle}</p> : null}
      </div>
      {aside}
    </header>
  );
}
