"use client";

import { useEffect, useLayoutEffect, useState } from "react";
import { useMatrixAgent, useMatrixAgentStore } from "./matrix-agent-store.js";
import type { AgentInboxTarget } from "../agent-inbox-model.js";
import type { RabbitNeed } from "./rabbit-attention.js";
import { placePeek, type Point, type Rect, type Size } from "./placement.js";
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
const PEEK_REPLACE_MS = 250;

export function AttentionPeek({ need, rabbit, viewport, onOpen, zIndex }: {
  need: RabbitNeed | null; rabbit: Rect; viewport: Size; zIndex: number;
  onOpen?: (target: AgentInboxTarget | undefined) => void;
}) {
  const store = useMatrixAgentStore();
  const peek = useMatrixAgent((snapshot) => snapshot.peek);
  const key = need?.key ?? null;
  // The peek's state lives in the store, so hover cards, drags and the overlay
  // replacing this component never restart it or bring a dismissed one back.
  useEffect(() => {
    if (key) store.beginPeek(key, Date.now() + PEEK_VISIBLE_MS);
  }, [key, store]);
  const showing = peek && key && peek.key === key ? peek : null;
  useEffect(() => {
    if (!showing) return;
    const timer = setTimeout(() => store.endPeek(showing.key), Math.max(0, showing.until - Date.now()));
    return () => clearTimeout(timer);
  }, [showing, store]);
  const [point, setPoint] = useState<Point | null>(null);
  useLayoutEffect(() => {
    if (!showing) return;
    // A composer can appear, move or grow without changing the rabbit's props.
    const measure = () => {
      const next = placePeek(rabbit, PEEK_SIZE, viewport, composerRects());
      setPoint(previous => {
        if (!previous || !next) return next;
        return previous.left === next.left && previous.top === next.top ? previous : next;
      });
    };
    measure();
    const interval = setInterval(measure, PEEK_REPLACE_MS);
    return () => clearInterval(interval);
  }, [showing, rabbit, viewport]);
  if (!need || !showing || !point) return null;
  return <div role="status" aria-live="polite" className="matrix-agent-peek ph-no-capture" data-testid="rabbit-peek"
    style={{ left: point.left, top: point.top, width: PEEK_SIZE.width, zIndex }}>
    <span className="min-w-0 flex-1 truncate">{peekText(need)}</span>
    <button type="button" className="matrix-agent-peek-open" onClick={() => { store.endPeek(need.key); onOpen?.(need.target); }}>Open</button>
  </div>;
}
