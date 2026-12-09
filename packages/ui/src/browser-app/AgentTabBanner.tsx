"use client";

import { Bot, Play } from "lucide-react";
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

const PRIMARY = "inline-flex h-6 items-center gap-1.5 rounded-lg px-2 text-[12px] font-medium tracking-[0.01em] disabled:opacity-50";
const PRIMARY_STYLE = { background: "var(--text-primary, var(--foreground, #171717))", color: "var(--bg-surface, var(--background, #fafafa))" };

/**
 * WS-9 C4 (spec 2787 B-9, Figma 20.3 `3114:61651`): the strip above an agent's tab. It is observe-only
 * by default; Take control pauses the agent until Hand back. It sits in the layout, not over the page,
 * because Electron's native page view would cover an overlay. `agentName` / `fromComputer` come from
 * the browser-use run (section 84) when known.
 */
export function AgentTabBanner({ phase, computerName, agentName, fromComputer, busy = false, onTakeControl, onHandBack }: {
  phase: AgentTabPhase;
  computerName: string;
  /** The driving agent, e.g. "ux-pass · codex". */
  agentName?: string;
  /** The computer the agent runs on, when it differs from the tab's. */
  fromComputer?: string;
  /** A Take control or Hand back request is in flight. */
  busy?: boolean;
  onTakeControl: () => void;
  onHandBack: () => void;
}) {
  const observing = phase === "agent" || phase === "paused" || phase === "idle";
  const driving = phase === "agent" && agentName;
  const message = driving ? `${agentName} is driving this tab from ${fromComputer ?? computerName}` : MESSAGE[phase](computerName);
  return (
    <div
      className="flex shrink-0 items-center gap-2.5 border-b px-3 py-2 text-[12px]"
      style={{ borderColor: "var(--border-subtle, rgba(0,0,0,.08))", background: "color-mix(in srgb, var(--info-text, #1d4ed8) 10%, transparent)" }}
      data-agent-tab={phase}
    >
      <span className="inline-flex size-4 shrink-0 items-center justify-center rounded" style={PRIMARY_STYLE}>
        <Bot size={11} aria-hidden="true" /><span className="sr-only">Agent</span>
      </span>
      <span role="status" className="min-w-0 flex-1 truncate font-medium tracking-[0.01em]" style={{ color: "var(--info-text, #1d4ed8)" }}>{message}</span>
      {phase !== "unavailable" ? (
        <span aria-current={observing ? "true" : undefined} className="flex h-8 shrink-0 items-center px-0.5 text-[13px] font-medium"
          style={observing ? { borderBottom: "2px solid var(--text-primary, var(--foreground))" } : { color: "var(--text-secondary, var(--muted-foreground))" }}>
          Observe
        </span>
      ) : null}
      {observing ? (
        <button type="button" data-variant="primary" className={PRIMARY} style={PRIMARY_STYLE} disabled={busy} onClick={onTakeControl}>
          <Play size={12} aria-hidden="true" />Take control
        </button>
      ) : null}
      {phase === "human" ? (
        <button type="button" data-variant="primary" className={PRIMARY} style={PRIMARY_STYLE} disabled={busy} onClick={onHandBack}>
          <Play size={12} aria-hidden="true" />Hand back
        </button>
      ) : null}
    </div>
  );
}
