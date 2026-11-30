"use client";

import { useEffect, useEffectEvent, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Hammer, ScanSearch, Sparkles, X } from "lucide-react";
import { Button } from "../Button.js";
import type { FactoryEmployee } from "@matrix-os/contracts/factory/client";
import type { ControlTowerClient } from "./client.js";
import type { Semantic } from "./model.js";
import { useEmployeeAvatarSrc } from "./use-employee-avatar.js";
import { PRESENCE_LABEL, avatarSpec, type PresenceState } from "./team-model.js";

/** Status pill: a tinted fill and its label (never colour alone). */
export function StatusPill({ semantic, children }: { semantic: Semantic; children: ReactNode }) {
  return <span className="ct-pill" data-tone={semantic}>{children}</span>;
}

/** Four dotted fields that echo the brand mark's dot grid; the name picks one. */
const DOT_PATTERNS: readonly (readonly (readonly [number, number])[])[] = [
  [[8, 9], [13, 6], [18, 9], [6, 15], [26, 15], [9, 22], [23, 23], [16, 27]],
  [[9, 7], [16, 5], [23, 7], [5, 13], [27, 13], [6, 21], [26, 20], [12, 27], [20, 27]],
  [[7, 10], [12, 5], [20, 5], [25, 10], [27, 18], [22, 26], [10, 26], [5, 18]],
  [[11, 6], [21, 6], [6, 12], [26, 12], [6, 20], [26, 20], [11, 26], [21, 26]],
];

/**
 * An employee's face: an uploaded image when `src` is given and loads, else deterministic
 * initials, brand hue and dot field; with an optional live status ring.
 */
export function EmployeeAvatar({ name, size = 32, presence, src }: { name: string; size?: number; presence?: PresenceState; src?: string | null }) {
  const spec = avatarSpec(name);
  const style = { "--ct-size": `${size}px` } as CSSProperties;
  // A photo the browser cannot decode falls back to the generated face; a new `src` gets a fresh try.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const shown = src && src !== failedSrc ? src : null;
  return <span className="ct-avatar" data-hue={spec.hue} data-presence={presence} data-ring={presence ? "" : undefined} style={style}
    role="img" aria-label={presence ? `${name}, ${PRESENCE_LABEL[presence]}` : name}>
    {shown ? <img className="ct-avatar__img" src={shown} alt="" draggable={false} onError={() => setFailedSrc(shown)} /> : <>
      <svg className="ct-avatar__dots" viewBox="0 0 32 32" aria-hidden>
        {DOT_PATTERNS[spec.pattern]!.map(([cx, cy]) => <circle key={`${cx}:${cy}`} cx={cx} cy={cy} r={1.35} fill="currentColor" />)}
      </svg>
      <span className="ct-avatar__initials" aria-hidden>{spec.initials}</span>
    </>}
  </span>;
}

/** An employee's avatar as the owner set it: their uploaded image, or the generated face. */
export function EmployeeFace({ client, employee, size, presence }: {
  client: ControlTowerClient; employee: Pick<FactoryEmployee, "id" | "name" | "avatar">; size?: number; presence?: PresenceState;
}) {
  const src = useEmployeeAvatarSrc(client, employee);
  return <EmployeeAvatar name={employee.name} size={size} presence={presence} src={src} />;
}

const ROLE_ICONS = { engineer: Hammer, reviewer: ScanSearch } as const;

/** A role's tile: a square (roles are not people) in the role's brand hue with its icon. */
export function RoleTile({ roleId }: { roleId: string }) {
  const hue = avatarSpec(roleId).hue;
  const Icon = ROLE_ICONS[roleId as keyof typeof ROLE_ICONS] ?? Sparkles;
  return <span className="ct-role-tile" aria-hidden style={{ background: `var(--ct-${hue}-100)`, color: `var(--ct-${hue}-800)` }}><Icon size={18} /></span>;
}

export function PresenceLabel({ presence }: { presence: PresenceState }) {
  return <span className="ct-presence" data-presence={presence}>{PRESENCE_LABEL[presence]}</span>;
}

/** Onboarding-style empty state: icon, headline, description, call to action. */
export function EmptyState({ icon, title, description, action, onAction, secondary }: {
  icon: ReactNode; title: string; description: string; action?: string; onAction?: () => void; secondary?: ReactNode;
}) {
  const primary = action && onAction ? <Button onClick={onAction}>{action}</Button> : null;
  return <div className="ct-empty">
    <div className="ct-empty__icon" aria-hidden>{icon}</div>
    <p className="ct-empty__title">{title}</p>
    <p className="ct-empty__text">{description}</p>
    {primary || secondary ? <div className="ct-empty__actions">{primary}{secondary}</div> : null}
  </div>;
}

/** A compact text action; disabled (not hidden) when the surface provides no handler. */
export function ActionButton({ children, onClick, label, tone }: { children: ReactNode; onClick?: () => void; label?: string; tone?: "danger" }) {
  return <button type="button" className="ct-link" onClick={onClick} disabled={!onClick} aria-label={label} data-tone={tone}>{children}</button>;
}

export function Skeleton({ width = "100%", height = 16, radius }: { width?: number | string; height?: number; radius?: number }) {
  return <span className="ct-skel" aria-hidden style={{ display: "block", width, height, ...(radius ? { borderRadius: radius } : {}) }} />;
}

const FOUR = [0, 1, 2, 3] as const;

/** First-load placeholder in the shape of the overview. */
export function OverviewSkeleton() {
  return <div className="ct-loading" role="status" aria-label="Loading Control Tower">
    <Skeleton width={220} height={30} />
    <div className="ct-loading__row">{FOUR.map((index) => <Skeleton key={index} height={84} radius={14} />)}</div>
    <Skeleton width={300} height={36} radius={12} />
    <div className="ct-loading__row">{FOUR.map((index) => <Skeleton key={index} height={180} radius={16} />)}</div>
  </div>;
}

/**
 * A side panel over the content (no layout shift): scrim light dismiss, Escape,
 * focus moves in on open and back to the opener on close.
 */
export function SidePanel({ label, onClose, children }: { label: string; onClose(): void; children: ReactNode }) {
  const panel = useRef<HTMLDialogElement>(null);
  const close = useEffectEvent(onClose);
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      // A dialog opened above the panel (hire, new task) handles its own Escape.
      if (document.querySelector("dialog[open]:not(.ct-panel)")) return;
      event.preventDefault();
      close();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  return <>
    <div className="ct-scrim" role="presentation" onClick={onClose} />
    <dialog ref={panel} open className="ct-panel" aria-label={label} tabIndex={-1}>{children}</dialog>
  </>;
}

export function PanelClose({ label, onClose }: { label: string; onClose(): void }) {
  return <button type="button" className="ct-icon-btn" aria-label={label} onClick={onClose}><X size={16} aria-hidden /></button>;
}
