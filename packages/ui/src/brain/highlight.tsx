import { Fragment, type ReactNode } from "react";
import type { BrainSnippet } from "@matrix-os/contracts/brain";

/** Renders a snippet as text with <mark> spans. Ranges are clamped and ordered; nothing is parsed as HTML. */
export function Highlighted({ snippet }: { snippet: BrainSnippet }): ReactNode {
  const { text } = snippet;
  const ranges = snippet.highlights
    .map(([start, end]) => [Math.max(0, Math.min(start, text.length)), Math.max(0, Math.min(end, text.length))] as const)
    .filter(([start, end]) => end > start)
    .sort((x, y) => x[0] - y[0]);
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const [start, end] of ranges) {
    if (start < cursor) continue;
    if (start > cursor) parts.push(<Fragment key={`t${cursor}`}>{text.slice(cursor, start)}</Fragment>);
    parts.push(<mark key={`m${start}`} className="mxb-mark">{text.slice(start, end)}</mark>);
    cursor = end;
  }
  if (cursor < text.length) parts.push(<Fragment key={`t${cursor}`}>{text.slice(cursor)}</Fragment>);
  return <>{parts}</>;
}
