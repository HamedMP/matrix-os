"use client";

import { Bot, Hand, Play } from "lucide-react";
import type { SharedBrowserState } from "@matrix-os/contracts";

export type AgentTabPhase = SharedBrowserState["phase"];

const MESSAGE: Record<AgentTabPhase, (computer: string) => string> = {
  idle: (computer) => `An agent's tab on ${computer} · You're observing`,
  agent: (computer) => `An agent is using this tab on ${computer} · You're observing`,
  pausing: () => "Pausing the agent…",
  paused: () => "The agent is paused · You're observing",
  human: () => "You have control · the agent is paused",
  resuming: () => "Handing back to the agent…",
  unavailable: (computer) => `Agent control isn't available on ${computer}`,
};

/**
 * WS-9 C4 (spec 2787 B-9, Figma 20.3): the strip above an agent's tab. It is observe-only
 * by default; Take control pauses the agent until Hand back. It sits in the layout, not
 * over the page, because Electron's native page view would cover an overlay.
 */
export function AgentTabBanner({ phase, computerName, busy = false, onTakeControl, onHandBack }: {
  phase: AgentTabPhase;
  computerName: string;
  /** A Take control or Hand back request is in flight. */
  busy?: boolean;
  onTakeControl: () => void;
  onHandBack: () => void;
}) {
  const canTake = phase === "agent" || phase === "paused" || phase === "idle";
  const button = "inline-flex items-center gap-1 rounded border px-2 py-0.5 disabled:opacity-50";
  return (
    <div className="flex shrink-0 items-center gap-2 border-b px-3 py-1.5 text-[12px]" style={{ borderColor: "var(--border-subtle, rgba(0,0,0,.08))", background: "var(--bg-hover, rgba(0,0,0,.04))" }} data-agent-tab={phase}>
      <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium" style={{ background: "var(--accent-subtle, rgba(37,99,235,.12))", color: "var(--accent, #2563eb)" }}>
        <Bot size={12} aria-hidden="true" />Agent
      </span>
      <span role="status" className="min-w-0 flex-1 truncate">{MESSAGE[phase](computerName)}</span>
      {canTake ? (
        <button type="button" className={button} disabled={busy} onClick={onTakeControl}><Hand size={12} aria-hidden="true" />Take control</button>
      ) : null}
      {phase === "human" ? (
        <button type="button" className={button} disabled={busy} onClick={onHandBack}><Play size={12} aria-hidden="true" />Hand back</button>
      ) : null}
    </div>
  );
}
