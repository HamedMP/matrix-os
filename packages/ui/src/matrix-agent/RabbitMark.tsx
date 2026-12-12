"use client";

import { rabbitAriaLabel } from "./rabbit-attention.js";
import { useMatrixAgent, useMatrixAgentStore } from "./matrix-agent-store.js";
import { RabbitGlyph } from "./RabbitGlyph.js";

/**
 * The Matrix agent in the Studio and Desktop top bars (Figma 18.7, 3084:32753):
 * idle, working (a ring that breathes on a 2.4 s loop) and needs-you (a solid dot).
 * Clicking opens the agent.
 */
export function RabbitMark({ onOpen, onPrefetch }: {
  /** Called after the agent opens, for hosts that also log or move focus. */
  onOpen?: () => void;
  /** Hover or focus intent; hosts warm lazy chunks here. It must never start a session. */
  onPrefetch?: () => void;
}) {
  const store = useMatrixAgentStore();
  const attention = useMatrixAgent((snapshot) => snapshot.attention);
  const open = useMatrixAgent((snapshot) => snapshot.open);
  return <button type="button" aria-label={rabbitAriaLabel(attention)} aria-expanded={open} data-state={attention.state}
    data-matrix-agent-trigger="" title="Matrix agent (⌘J)"
    className="matrix-agent-mark no-drag relative flex size-7 shrink-0 items-center justify-center rounded-md outline-none transition-colors hover:bg-black/5 focus-visible:ring-2 focus-visible:ring-current"
    onPointerEnter={onPrefetch} onFocus={onPrefetch}
    onClick={() => { store.toggle(); onOpen?.(); }}>
    {attention.state === "working" ? <span aria-hidden="true" data-testid="rabbit-working-ring" className="matrix-agent-ring" /> : null}
    <RabbitGlyph size={15} />
    {attention.state === "needs" ? <span aria-hidden="true" data-testid="rabbit-needs-dot" className="matrix-agent-dot" /> : null}
  </button>;
}
