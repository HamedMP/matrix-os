import type { ReactNode } from "react";
import { MASCOT_HEADS } from "@matrix-os/brand";
import { InfoTip } from "../studio-section/SectionStates.js";
import "./compute-onboarding.css";

export interface PageHeroProps {
  /** "Settings / Computers / Add". Hosts that draw their own breadcrumb (Settings frame) pass none. */
  crumbs?: readonly string[];
  title: string;
  subtitle?: string;
  info?: string;
  actions?: ReactNode;
  /** The plush rabbit at the top right (Figma `Mascot/Rabbit 3D`, no background). */
  mascot?: boolean;
}

/** Section 87 page header: breadcrumb, title, one short line, actions, and the rabbit. */
export function PageHero({ crumbs, title, subtitle, info, actions, mascot = true }: PageHeroProps) {
  return (
    <header className="cx-hero">
      <div className="cx-hero-text">
        {crumbs && crumbs.length > 0 ? <nav className="cx-crumbs" aria-label="Breadcrumb">{crumbs.join(" / ")}</nav> : null}
        <h1 className="cx-title">{title}</h1>
        {/* The tooltip renders block elements, so the row is a div with the text beside it, not a paragraph around it. */}
        {subtitle ? <div className="cx-subtitle"><span>{subtitle}</span>{info ? <InfoTip label={info} /> : null}</div> : null}
      </div>
      {actions ? <div className="cx-hero-actions">{actions}</div> : null}
      {mascot && !actions ? <img className="cx-mascot" src={MASCOT_HEADS.cream.src} alt="" aria-hidden="true" width={56} height={56} draggable={false} /> : null}
    </header>
  );
}

/** "Details ▸" disclosure used under cards; details stay one click away. */
export function DetailsToggle({ open, onToggle, label = "Details" }: { open: boolean; onToggle: () => void; label?: string }) {
  return (
    <button type="button" className="cx-details" aria-expanded={open} onClick={onToggle}>
      {label} <span aria-hidden="true">{open ? "▾" : "▸"}</span>
    </button>
  );
}
