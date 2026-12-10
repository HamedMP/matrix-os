/**
 * jsdom has no layout. This stands in for a Chat column: the transcript's viewport and the composer card share
 * 600px, the transcript holds 2000px of content, and scrollTop clamps like a browser. The card is 84px idle and
 * `listeningHeight` while the 18.2 dictation preview is showing (a wrapped transcript).
 */
export function stubTranscriptLayout(container: HTMLElement, { listeningHeight = 120 } = {}) {
  const content = container.querySelector<HTMLElement>('[data-slot="message-scroller-content"]');
  const scroller = content?.parentElement;
  const card = container.querySelector<HTMLElement>(".prompt-card");
  if (!content || !scroller || !card) throw new Error("render a transcript and a composer first");
  const cardHeight = () => (card.querySelector('[aria-label="Dictation preview"]') ? listeningHeight : 84);
  const clientHeight = () => 600 - cardHeight();
  const max = () => 2000 - clientHeight();
  let top = 0;
  Object.defineProperty(card, "offsetHeight", { configurable: true, get: cardHeight });
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => 2000 });
  Object.defineProperty(scroller, "clientHeight", { configurable: true, get: clientHeight });
  Object.defineProperty(scroller, "scrollTop", {
    configurable: true,
    get: () => { top = Math.min(top, max()); return top; },
    set: (value: number) => { top = Math.max(0, Math.min(value, max())); },
  });
  const rows = [...content.querySelectorAll<HTMLElement>("[data-message-id]")];
  rows.forEach((row, index) => Object.defineProperty(row, "offsetTop", { configurable: true, get: () => 400 * (index + 1) }));
  return {
    scroller,
    /** Where a message sits in the transcript's viewport. */
    place: (id: string) => {
      const row = content.querySelector<HTMLElement>(`[data-message-id="${id}"]`);
      if (!row) throw new Error(`no message ${id}`);
      return row.offsetTop - scroller.scrollTop;
    },
    /** Pixels between the viewport's bottom and the end of the transcript. */
    gap: () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight,
    pinToEnd: () => { scroller.scrollTop = max(); },
  };
}
