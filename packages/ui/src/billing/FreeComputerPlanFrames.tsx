"use client";

import { useState, type ReactNode } from "react";
import { Check, Moon, Power, X, Zap } from "lucide-react";
import { Button } from "../Button.js";
import { IconButton } from "../studio/primitives/IconButton.js";
import { ToastCard } from "../studio/shell/ToastCard.js";
import "./free-computer-plan-frames.css";

export function FreeComputerAsleep({ idleMinutes, starter, onWake, onCheckout, pending }: {
  idleMinutes: number;
  starter?: { monthlyUsd: number; memoryGb: number };
  onWake(): void;
  onCheckout(slug: "matrix_starter"): void;
  pending?: "wake" | "checkout";
}) {
  const idle = idleMinutes % 60 === 0 ? `${idleMinutes / 60}h` : `${idleMinutes} minutes`;
  return <section className="mx-free-asleep" aria-label="Sleeping computer">
    <article className="mx-free-plan-card">
      <span className="mx-free-moon"><Moon size={18} aria-hidden /></span>
      <h2>Your free computer is asleep</h2>
      <p>Slept after {idle} idle. All data safe.</p>
      <Button tone="studio" variant="outline" size="md" disabled={!!pending} onClick={onWake}>
        <Power size={12} aria-hidden />{pending === "wake" ? "Waking up…" : "Wake up · about 20 s"}
      </Button>
    </article>
    {starter && <article className="mx-free-plan-card mx-free-plan-upgrade">
      <div className="mx-free-plan-heading"><h3>Keep it always on</h3><span>Starter</span></div>
      <p>${starter.monthlyUsd}/mo · always on · {starter.memoryGb} GB</p>
      <ul>{["Rabbits run on schedules all night", "Long agent runs finish while you’re away", "Your terminals stay warm"].map(text =>
        <li key={text}><Check size={14} aria-hidden />{text}</li>)}</ul>
      <Button tone="studio" variant="primary" size="md" disabled={!!pending} onClick={() => onCheckout("matrix_starter")}>
        {pending === "checkout" ? "Opening checkout…" : `Keep it always on · $${starter.monthlyUsd}/mo`}
      </Button>
      <small>Goes straight to checkout · cancel any time</small>
    </article>}
  </section>;
}

/** Mount only when Starter is confirmed. Real workspace content stays mounted beneath the banner. */
export function StarterConfirmation({ renewalLabel, receiptEmail, onManageBilling, onOpenComputer, children }: {
  renewalLabel?: string;
  receiptEmail?: string;
  onManageBilling(): void;
  onOpenComputer(): void;
  children: ReactNode;
}) {
  const [bannerOpen, setBannerOpen] = useState(true);
  const [toastOpen, setToastOpen] = useState(true);
  return <section className="mx-starter-confirmation" aria-label="Starter computer">
    {bannerOpen && <div className="mx-starter-banner">
      <Zap size={14} aria-hidden /><span>Starter active · always on{renewalLabel && ` · renews ${renewalLabel}`}</span>
      <Button tone="studio" variant="ghost" size="sm" onClick={onManageBilling}>Manage billing</Button>
      <IconButton icon={X} label="Dismiss plan banner" onClick={() => setBannerOpen(false)} />
    </div>}
    {children}
    {toastOpen && <div className="mx-starter-receipt">
      <ToastCard kind="done" title="You’re on Starter" body={receiptEmail ? `Always on · receipt sent to ${receiptEmail}.` : "Always on."}
        onDismiss={() => setToastOpen(false)}
        actions={[{ label: "Open", onClick: onOpenComputer }, { label: "Dismiss", onClick: () => setToastOpen(false) }]} />
    </div>}
  </section>;
}
