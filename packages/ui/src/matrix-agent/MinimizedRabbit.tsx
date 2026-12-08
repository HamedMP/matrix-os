"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { AgentInboxTarget } from "../agent-inbox-model.js";
import { RABBIT_SIZE, placeHint, resolveRabbitPoint, type MatrixAgentView, type Point, type RabbitEdge, type Size } from "./placement.js";
import { useRabbitPlacement, type RabbitPlacementStorage } from "./placement-store.js";
import { useRabbitDrag } from "./use-rabbit-drag.js";
import { useViewport } from "./use-viewport.js";
import { useMatrixAgent, useMatrixAgentStore } from "./matrix-agent-store.js";
import { rabbitAriaLabel, type RabbitAttention } from "./rabbit-attention.js";
import { RabbitGlyph } from "./RabbitGlyph.js";
import { RabbitBadge } from "./RabbitBadge.js";
import { AttentionPeek } from "./AttentionPeek.js";

const HOVER_DELAY_MS = 300;
const EDGE_LABEL = { left: "left", right: "right", top: "top", bottom: "bottom" } as const;
// Sizes the hints are placed by (one line, nowrap); generous so the clamp keeps them on screen.
const DRAG_HINT_SIZE = { width: 200, height: 32 };
const TUCKED_HINT_SIZE = { width: 300, height: 32 };

function statusWord(attention: RabbitAttention): string {
  return attention.state === "needs" ? "needs you" : attention.state === "working" ? "working" : "idle";
}

/** The hover card from 76 Mascot · Usage (3160:126197). */
function HoverCard({ attention, left, top, zIndex }: { attention: RabbitAttention; left: number; top: number; zIndex: number }) {
  const activity = attention.topNeed?.title
    ?? (attention.runningCount > 0 ? `${attention.runningCount} agent${attention.runningCount === 1 ? "" : "s"} running` : "Nothing running");
  return <div role="tooltip" className="matrix-agent-card ph-no-capture" data-testid="rabbit-hover-card" style={{ left, top, zIndex }}>
    <p className="matrix-agent-card-title">the rabbit · <span data-state={attention.state}>{statusWord(attention)}</span></p>
    <p className="matrix-agent-card-line">{activity}</p>
    {attention.needsCount > 0 ? <p className="matrix-agent-card-needs">{attention.needsCount} task{attention.needsCount === 1 ? "" : "s"} need{attention.needsCount === 1 ? "s" : ""} you</p> : null}
    <p className="matrix-agent-card-hint">Click to open Chat · drag to move</p>
  </div>;
}

/**
 * The minimized Matrix agent (Figma 18.5): a 48 px bubble that drags, snaps to the
 * nearest edge (tucked half out), remembers its spot per view, and badges what needs
 * you. Hidden while the overlay is open.
 */
export function MinimizedRabbit({ view, zIndex, onOpenTarget, storage }: {
  view: MatrixAgentView;
  /** From the host's layering table (SHELL_Z_INDEX / DESKTOP_Z_INDEX): above windows, below Settings. */
  zIndex: number;
  onOpenTarget?: (target: AgentInboxTarget | undefined) => void;
  storage?: RabbitPlacementStorage;
}) {
  const store = useMatrixAgentStore();
  const attention = useMatrixAgent((snapshot) => snapshot.attention);
  const hidden = useMatrixAgent((snapshot) => snapshot.open && snapshot.surface === "overlay");
  const viewport = useViewport();
  const [placement, setPlacement] = useRabbitPlacement(view, storage);
  const [hover, setHover] = useState(false);
  const [hoverIntent, setHoverIntent] = useState(false);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  useEffect(() => {
    if (!hoverIntent) { setHover(false); return; }
    const timer = setTimeout(() => setHover(true), HOVER_DELAY_MS);
    return () => clearTimeout(timer);
  }, [hoverIntent]);
  const { drag, handlers } = useRabbitDrag({ placement, viewport, onPlace: setPlacement, onActivate: () => store.open({ surface: "overlay" }) });
  if (!mounted || hidden) return null;

  const rest = resolveRabbitPoint(placement, viewport);
  const point = drag.point ?? rest;
  const tucked = drag.point ? null : rest.tucked;
  return createPortal(<>
    {drag.zone ? <div aria-hidden="true" className="matrix-agent-zone" data-edge={drag.zone} data-testid="rabbit-snap-zone" style={{ zIndex }} /> : null}
    <button type="button" aria-label={rabbitAriaLabel(attention)} data-state={attention.state} data-tucked={tucked ?? undefined}
      data-testid="minimized-rabbit" aria-keyshortcuts="Meta+J"
      className="matrix-agent-bubble" style={{ left: point.left, top: point.top, width: RABBIT_SIZE, height: RABBIT_SIZE, zIndex, touchAction: "none" }}
      onPointerEnter={() => setHoverIntent(true)} onPointerLeave={() => setHoverIntent(false)}
      onFocus={() => setHoverIntent(true)} onBlur={() => setHoverIntent(false)}
      {...handlers}>
      {attention.state === "working" ? <span aria-hidden="true" className="matrix-agent-ring" /> : null}
      <RabbitGlyph size={22} />
      <RabbitBadge />
    </button>
    <BubbleAnnotations attention={attention} point={point} dragging={drag.point !== null} zone={drag.zone} tucked={tucked} hover={hover}
      viewport={viewport} zIndex={zIndex} onOpenTarget={onOpenTarget} />
  </>, document.body);
}

/** Exactly one of: the drag hint, the tucked hint, the hover card or the attention peek. */
function BubbleAnnotations({ attention, point, dragging, zone, tucked, hover, viewport, zIndex, onOpenTarget }: {
  attention: RabbitAttention; point: Point; dragging: boolean; zone: RabbitEdge | null; tucked: RabbitEdge | null; hover: boolean;
  viewport: Size; zIndex: number; onOpenTarget?: (target: AgentInboxTarget | undefined) => void;
}) {
  if (dragging) {
    if (!zone) return null;
    const at = placeHint(point, DRAG_HINT_SIZE, viewport);
    return <div className="matrix-agent-hint" style={{ left: at.left, top: at.top, zIndex }}>Release to snap {EDGE_LABEL[zone]}</div>;
  }
  if (hover && tucked) {
    const at = placeHint(point, TUCKED_HINT_SIZE, viewport);
    return <div role="tooltip" className="matrix-agent-hint" style={{ left: at.left, top: at.top, zIndex }}>Tucked into the edge · click or ⌘J to open</div>;
  }
  if (hover) {
    const left = Math.max(8, Math.min(point.left + RABBIT_SIZE / 2 - 120, viewport.width - 248));
    const top = point.top > 140 ? point.top - 122 : point.top + RABBIT_SIZE + 10;
    return <HoverCard attention={attention} left={left} top={top} zIndex={zIndex} />;
  }
  const rabbitRect = { left: point.left, top: point.top, width: RABBIT_SIZE, height: RABBIT_SIZE };
  return <AttentionPeek need={attention.topNeed} rabbit={rabbitRect} viewport={viewport} zIndex={zIndex} onOpen={onOpenTarget} />;
}
