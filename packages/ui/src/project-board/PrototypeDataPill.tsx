"use client";

import * as Popover from "@radix-ui/react-popover";
import { FlaskConical } from "lucide-react";
import { POPOVER_LAYER } from "../layering.js";
import { focusRing, menuSurfaceStyle, tone } from "./board-style.js";

/** Marks a board as running on fixture data, with the fixture's demo toggles one click away. */
export function PrototypeDataPill({ simulateFailure, onSimulateFailureChange, empty, onEmptyChange, onReset }: {
  simulateFailure: boolean;
  onSimulateFailureChange(on: boolean): void;
  empty: boolean;
  onEmptyChange(empty: boolean): void;
  onReset(): void;
}) {
  return <Popover.Root>
    <Popover.Trigger asChild>
      <button type="button" data-testid="prototype-data-pill"
        className={`inline-flex h-6 items-center gap-1 rounded-full border border-dashed px-2 text-[11px] font-semibold hover:bg-[var(--bg-hover)] ${focusRing}`}
        style={{ borderColor: "var(--warning)", color: "var(--warning-text, var(--warning))" }}>
        <FlaskConical size={11} aria-hidden />Prototype data
      </button>
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content align="end" sideOffset={6} collisionPadding={12} className="w-64 rounded-xl border p-3 text-[13px] shadow-lg"
        style={{ ...menuSurfaceStyle, zIndex: POPOVER_LAYER }}>
        <p className="font-semibold">Prototype data</p>
        <p className="mt-1 text-[12.5px] leading-[17px]" style={tone.secondary}>
          These tasks are made up and live only in this window. Nothing is saved, and reloading resets them.
        </p>
        <div className="mt-3 flex flex-col gap-2">
          <label className="flex items-center justify-between gap-3">
            Simulate failures
            <input type="checkbox" checked={simulateFailure} onChange={(event) => onSimulateFailureChange(event.currentTarget.checked)} />
          </label>
          <label className="flex items-center justify-between gap-3">
            Show the empty board
            <input type="checkbox" checked={empty} onChange={(event) => onEmptyChange(event.currentTarget.checked)} />
          </label>
          <button type="button" onClick={onReset} className={`self-start rounded-lg px-2 py-1 text-[12.5px] underline-offset-2 hover:underline ${focusRing}`} style={tone.secondary}>
            Reset sample data
          </button>
        </div>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
