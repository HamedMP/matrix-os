"use client";

import { Sparkles } from "lucide-react";

/** A remote agent driving a tab on This computer (Figma 83.2); supplied by the browser-use run (section 84). */
export interface LocalTabAgent {
  agentName: string;
  /** What it is doing right now, e.g. `clicking “Menu”`. */
  step?: string;
}

const ACCENT = "var(--brand-accent, var(--studio-brand-accent, #748e59))";

/** The strip above an agent-driven This computer tab: who drives it, Take over and Stop (Figma 83.2). */
export function LocalAgentBanner({ agent, onTakeOver, onStop }: { agent: LocalTabAgent; onTakeOver?: () => void; onStop?: () => void }) {
  const label = `${agent.agentName} driving this tab`;
  return (
    <div role="region" aria-label={label} className="flex shrink-0 items-center gap-2.5 border-b px-3 py-1.5 text-[12px]"
      style={{ borderColor: "var(--border-subtle, rgba(0,0,0,.08))", background: "color-mix(in srgb, var(--info-text, #1d4ed8) 8%, transparent)" }}>
      <span className="inline-flex size-4 shrink-0 items-center justify-center rounded" style={{ background: "var(--danger-text, #c2410c)", color: "#fff" }}>
        <Sparkles size={10} aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1 truncate font-medium" style={{ color: "var(--info-text, #1d4ed8)" }}>{label}</span>
      {onTakeOver ? (
        <button type="button" onClick={onTakeOver} className="inline-flex h-6 items-center rounded-lg border px-2 text-[12px] font-medium"
          style={{ background: "var(--bg-surface, var(--background, #fff))", borderColor: "var(--border-strong, rgba(0,0,0,.16))" }}>Take over</button>
      ) : null}
      {onStop ? (
        <button type="button" onClick={onStop} className="inline-flex h-6 items-center rounded-lg px-2 text-[12px] font-medium hover:bg-[var(--bg-hover,rgba(0,0,0,.05))]">Stop</button>
      ) : null}
    </div>
  );
}

/** The accent outline and current-step chip over a page while an agent drives it. */
export function LocalAgentFrame({ agent }: { agent: LocalTabAgent }) {
  return (
    <div className="pointer-events-none absolute inset-0 z-10 border-2" style={{ borderColor: ACCENT }}>
      {agent.step ? (
        <span role="status" aria-label="Agent step" className="absolute left-10 top-[172px] rounded px-1.5 py-0.5 text-[11px] font-medium text-white" style={{ background: ACCENT }}>
          {agent.agentName} · {agent.step}
        </span>
      ) : null}
    </div>
  );
}
