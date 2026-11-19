"use client";

import { useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { POPOVER_LAYER } from "../layering.js";
import type { FixtureMessageBoard } from "./fixture-client.js";
import { textPrimary, textTertiary } from "./presentation.js";

/** "Prototype data" pill: the board shows fixture data, with controls to try the empty and failure states. */
export function FixtureControls({ fixture }: { fixture: FixtureMessageBoard }) {
  const [open, setOpen] = useState(false);
  const [failing, setFailing] = useState(() => fixture.isFailing());
  const item = "flex min-h-9 w-full items-center rounded-lg px-2 text-left text-sm outline-none hover:bg-[var(--bg-hover)] focus-visible:ring-2 focus-visible:ring-[var(--composer-focus,var(--primary,currentColor))]";
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Popover.Trigger asChild>
      <button type="button" aria-label="Prototype data options"
        className="inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-[11px] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-[var(--composer-focus,var(--primary,currentColor))]"
        style={{ background: "var(--warning-muted)", color: "var(--warning-text)" }}>
        <span aria-hidden className="size-1.5 rounded-full" style={{ background: "currentColor" }} />
        Prototype data{failing ? " · failing" : ""}
      </button>
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content side="bottom" align="end" sideOffset={6} aria-label="Prototype data"
        className="w-64 rounded-xl border p-1.5 shadow-xl" style={{ zIndex: POPOVER_LAYER, borderColor: "var(--border-default, var(--border))", background: "var(--bg-overlay, var(--popover))" }}>
        <p className="px-2 pb-1.5 pt-1 text-xs" style={textTertiary}>Sample data held in this window. Nothing is saved, and changes are lost when the window closes.</p>
        <button type="button" role="menuitemcheckbox" aria-checked={failing} className={item} style={textPrimary}
          onClick={() => { const next = !failing; fixture.setFailing(next); setFailing(next); }}>
          {failing ? "Stop simulating failures" : "Simulate failures"}
        </button>
        <button type="button" className={item} style={textPrimary} onClick={() => { fixture.reset(true); setOpen(false); }}>Show an empty board</button>
        <button type="button" className={item} style={textPrimary} onClick={() => { fixture.reset(false); setOpen(false); }}>Restore sample data</button>
        <button type="button" className={item} style={textPrimary} onClick={() => { fixture.tickLiveAgent(); setOpen(false); }}>Agent posts progress now</button>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
