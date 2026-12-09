"use client";

import { Check, Globe2, Loader2, X } from "lucide-react";

/** One step an agent took in a tab (open, click, fill…). Supplied by the browser-use run (section 84). */
export interface AgentTabAction {
  id: string;
  verb: string;
  /** What it acted on: a URL, a link text, a field and its value. */
  target: string;
  /** Right-aligned detail: duration ("120 ms"), "now", or the route ("via build-server"). */
  detail?: string;
  state: "running" | "done" | "failed";
}

const STATE_ICON = {
  done: { label: "Done", Icon: Check, color: "var(--success-text, currentColor)" },
  running: { label: "Running", Icon: Loader2, color: "var(--info-text, currentColor)" },
  failed: { label: "Failed", Icon: X, color: "var(--danger-text, currentColor)" },
} as const;

/** The Agent actions column beside an agent-driven tab (Figma 20.3 `3114:61743`). */
export function AgentActionsPanel({ actions }: { actions: readonly AgentTabAction[] }) {
  return (
    <aside aria-label="Agent actions" className="flex w-[324px] shrink-0 flex-col gap-1.5 overflow-y-auto border-l p-3"
      style={{ borderColor: "var(--border-subtle, rgba(0,0,0,.08))", background: "var(--bg-sunken, var(--muted, #fafafa))" }}>
      <p className="text-[11px] font-medium uppercase tracking-[0.06em]" style={{ color: "var(--text-tertiary, var(--muted-foreground))" }}>Agent actions</p>
      {actions.length === 0 ? <p className="text-[12px]" style={{ color: "var(--text-secondary, var(--muted-foreground))" }}>No actions yet</p> : null}
      <ul className="flex flex-col gap-1.5">
        {actions.map((action) => {
          const state = STATE_ICON[action.state];
          return (
            <li key={action.id} className="flex h-[26px] items-center gap-2 rounded-md px-1">
              <Globe2 size={14} aria-hidden="true" className="shrink-0 opacity-70" />
              <span className="shrink-0 text-[12px] font-medium">{action.verb}</span>{" "}
              <span className="min-w-0 flex-1 truncate font-mono text-[12px]" style={{ color: "var(--text-secondary, var(--muted-foreground))" }}>{action.target}</span>
              {action.detail ? <>{" "}<span className="shrink-0 text-[11px]" style={{ color: "var(--text-tertiary, var(--muted-foreground))" }}>{action.detail}</span></> : null}
              <state.Icon size={12} aria-label={state.label} role="img" className={`shrink-0${action.state === "running" ? " animate-spin motion-reduce:animate-none" : ""}`} style={{ color: state.color }} />
            </li>
          );
        })}
      </ul>
      <p className="text-[12px]" style={{ color: "var(--text-secondary, var(--muted-foreground))" }}>Live view · Take control pauses the agent.</p>
    </aside>
  );
}
