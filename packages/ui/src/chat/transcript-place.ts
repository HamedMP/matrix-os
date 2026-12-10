import { useLayoutEffect, useRef, type RefObject } from "react";

/** Web's stick-to-bottom transcript and Electron's message scroller both mark their content with this slot. */
const TRANSCRIPT_CONTENT = '[data-slot="message-scroller-content"]';
/** A reader this close to the end is following the live edge (stick-to-bottom rests 1px short). */
const PINNED_GAP = 2;

/** The scrolling viewport of the Chat transcript nearest to the composer, skipping any inside the composer itself. */
export function findTranscriptScroller(composer: Element): HTMLElement | null {
  for (let node = composer.parentElement; node; node = node.parentElement) {
    for (const content of node.querySelectorAll(TRANSCRIPT_CONTENT)) {
      if (!composer.contains(content)) return content.parentElement;
    }
  }
  return null;
}

/**
 * The composer under the transcript grew by `growth` pixels (negative when it shrank) and the transcript's viewport
 * gave up the same height. A reader at the live edge stays there. Anyone else keeps the same message at the same
 * place, which a column layout already does by leaving scrollTop alone.
 */
export function keepTranscriptPlace(scroller: HTMLElement, growth: number): void {
  const gap = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
  if (gap - growth > PINNED_GAP) return;
  scroller.scrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
}

/**
 * Keep the reader's place in the transcript when the composer card holding `inside` changes height (Figma 18.2: the
 * listening card, Finish and Escape). Measures after every commit, before paint.
 */
export function useKeepTranscriptPlace(inside: RefObject<HTMLElement | null>): void {
  const lastHeight = useRef<number | null>(null);
  useLayoutEffect(() => {
    const card = inside.current?.closest<HTMLElement>(".prompt-card");
    if (!card) {
      lastHeight.current = null;
      return;
    }
    const height = card.offsetHeight;
    const growth = lastHeight.current === null ? 0 : height - lastHeight.current;
    lastHeight.current = height;
    if (growth === 0) return;
    const scroller = findTranscriptScroller(card);
    if (scroller) keepTranscriptPlace(scroller, growth);
  });
}
