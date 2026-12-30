import type { BrainSnippet } from "@matrix-os/contracts/brain";

/** Sentinels Postgres ts_headline wraps matches in; private-use code points never typed by people. */
export const HL_START = "";
export const HL_END = "";

/** Turns a sentinel-marked headline into plain text plus highlight ranges. */
export function toSnippet(marked: string, maxLength = 400): BrainSnippet {
  const clean = marked.replace(/\s+/g, " ").trim();
  let text = "";
  const highlights: Array<[number, number]> = [];
  let start = -1;
  for (const char of clean) {
    if (char === HL_START) { start = text.length; continue; }
    if (char === HL_END) {
      if (start >= 0 && highlights.length < 32) highlights.push([start, text.length]);
      start = -1;
      continue;
    }
    if (text.length >= maxLength) break;
    text += char;
  }
  return { text, highlights: highlights.filter(([a, b]) => b > a && b <= text.length) };
}

/** A snippet around a known character range in plain content. */
export function snippetAround(content: string, index: number, length: number, radius = 80): BrainSnippet {
  const from = Math.max(0, index - radius);
  const to = Math.min(content.length, index + length + radius);
  const prefix = from > 0 ? "…" : "";
  const raw = content.slice(from, to).replace(/\s/g, " ");
  const text = `${prefix}${raw}${to < content.length ? "…" : ""}`;
  const start = prefix.length + (index - from);
  return { text, highlights: [[start, start + length]] };
}
