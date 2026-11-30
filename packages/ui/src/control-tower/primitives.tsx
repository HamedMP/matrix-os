"use client";

import type { ReactNode } from "react";
import { Button } from "../Button.js";
import { Pill } from "../project-board/board-primitives.js";
import type { Semantic } from "./model.js";
import { secondaryButtonClass, tone } from "./style.js";

/** Status pill in the board's vocabulary (tinted fill, never colour alone: the label is the text). */
export function StatusPill({ semantic, children }: { semantic: Semantic; children: ReactNode }) {
  return <Pill semantic={semantic}>{children}</Pill>;
}

/** Onboarding-style empty state: icon, headline, description, call to action. */
export function EmptyState({ icon, title, description, action, onAction }: {
  icon: ReactNode; title: string; description: string; action?: string; onAction?: () => void;
}) {
  return <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-14 text-center">
    <div className="grid size-11 place-items-center rounded-2xl" style={{ ...tone.secondary, background: "var(--bg-hover, var(--muted))" }} aria-hidden>{icon}</div>
    <p className="text-[15px] font-semibold" style={tone.primary}>{title}</p>
    <p className="max-w-[360px] text-[13px]" style={tone.secondary}>{description}</p>
    {action && onAction ? <Button size="sm" onClick={onAction} className="mt-2">{action}</Button> : null}
  </div>;
}

/** A compact secondary action; disabled (not hidden) when the surface provides no handler. */
export function ActionButton({ children, onClick, label }: { children: ReactNode; onClick?: () => void; label?: string }) {
  return <button type="button" className={secondaryButtonClass} onClick={onClick} disabled={!onClick} aria-label={label}>{children}</button>;
}
