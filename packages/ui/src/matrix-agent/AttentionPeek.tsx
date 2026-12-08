"use client";

import { useEffect, useState } from "react";
import type { AgentInboxTarget } from "../agent-inbox-model.js";
import type { RabbitNeed } from "./rabbit-attention.js";
import { placePeek, type Rect, type Size } from "./placement.js";
import { COMPOSER_SELECTOR, PEEK_VISIBLE_MS, peekText } from "./peek.js";

const PEEK_SIZE: Size = { width: 320, height: 44 };
const MAX_AVOID = 8;

function composerRects(): Rect[] {
  if (typeof document === "undefined") return [];
  return [...document.querySelectorAll(COMPOSER_SELECTOR)].slice(0, MAX_AVOID).map((element) => {
    const rect = element.getBoundingClientRect();
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  });
}

/**
 * "fix-ci needs you · approve the test run?  Open" (18.5 peek 3084:32621). Shows once
 * per new item, hides after 6 s, and never covers a composer.
 */
export function AttentionPeek({ need, rabbit, viewport, onOpen, zIndex }: {
  need: RabbitNeed | null; rabbit: Rect; viewport: Size; zIndex: number;
  onOpen?: (target: AgentInboxTarget | undefined) => void;
}) {
  const [shownKey, setShownKey] = useState<string | null>(null);
  const [hidden, setHidden] = useState<string | null>(null);
  const key = need?.key ?? null;
  // A new item starts a fresh peek; the same item never peeks twice.
  if (key && key !== shownKey) { setShownKey(key); setHidden(null); }
  useEffect(() => {
    if (!key) return;
    const timer = setTimeout(() => setHidden(key), PEEK_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [key]);
  if (!need || hidden === need.key) return null;
  const point = placePeek(rabbit, PEEK_SIZE, viewport, composerRects());
  if (!point) return null;
  return <div role="status" aria-live="polite" className="matrix-agent-peek" data-testid="rabbit-peek"
    style={{ left: point.left, top: point.top, width: PEEK_SIZE.width, zIndex }}>
    <span className="min-w-0 flex-1 truncate">{peekText(need)}</span>
    <button type="button" className="matrix-agent-peek-open" onClick={() => { setHidden(need.key); onOpen?.(need.target); }}>Open</button>
  </div>;
}
