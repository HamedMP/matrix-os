import type { BrainAskResult } from "@matrix-os/contracts/brain";

export type AnswerPart = { kind: "text"; text: string } | { kind: "cite"; n: number };

/** Splits an answer into text and [n] citations ("[1][2]" is two citations). */
export function citationParts(answer: string): AnswerPart[] {
  const parts: AnswerPart[] = [];
  let last = 0;
  for (const match of answer.matchAll(/\[(\d{1,2})\]/g)) {
    const at = match.index ?? 0;
    if (at > last) parts.push({ kind: "text", text: answer.slice(last, at) });
    parts.push({ kind: "cite", n: Number(match[1]) });
    last = at + match[0].length;
  }
  if (last < answer.length) parts.push({ kind: "text", text: answer.slice(last) });
  return parts;
}

/** "searched 312 items · 2.1 s" from the counts the server actually searched. */
export function askStatusLine(result: Pick<BrainAskResult, "scope" | "durationMs">): string {
  const searched = Object.values(result.scope.searched).reduce((sum, count) => sum + count, 0);
  return `searched ${searched.toLocaleString("en-US")} ${searched === 1 ? "item" : "items"} · ${(result.durationMs / 1000).toFixed(1)} s`;
}
