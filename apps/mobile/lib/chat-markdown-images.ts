import { parse, postprocess, preprocess } from "micromark";

import type { TextFade } from "./chat-text-fade";

export type CollectChatImage = (source: string, label: string) => boolean;

interface ImageReference {
  start: number;
  end: number;
  label: string;
  source?: string;
}

export function collectChatMarkdownImages(
  text: string,
  offset: number,
  fades: TextFade[],
  collectImage: CollectChatImage,
): { text: string; fades: TextFade[] } {
  if (!text.includes("![")) return { text, fades };

  // Token offsets are relative to the source after a leading BOM is removed.
  const sourceStart = text.charCodeAt(0) === 0xFEFF ? 1 : 0;
  const events = postprocess(parse().document().write(preprocess()(text, undefined, true)));
  const collected: ImageReference[] = [];
  let image: ImageReference | undefined;
  let depth = 0;

  for (const [phase, token] of events) {
    const { type, start, end } = token;
    if (type === "image") {
      if (phase === "enter") {
        depth += 1;
        image ??= { start: start.offset + sourceStart, end: end.offset + sourceStart, label: "" };
      } else {
        depth -= 1;
        if (depth === 0 && image) {
          if (image.source && collectImage(image.source, image.label)) collected.push(image);
          image = undefined;
        }
      }
    } else if (image && depth === 1 && phase === "enter") {
      const value = () => text.slice(start.offset + sourceStart, end.offset + sourceStart);
      if (type === "labelText") image.label = value();
      if (type === "resourceDestinationString") image.source = value().replace(/\\([\\()])/g, "$1");
    }
  }

  if (collected.length === 0) return { text, fades };
  const spans: string[] = [];
  let cursor = 0;
  for (const { start, end } of collected) {
    spans.push(text.slice(cursor, start));
    cursor = end;
  }
  spans.push(text.slice(cursor));
  const visible = spans.join("");

  return {
    text: visible.trim() ? visible : "",
    fades: fades.map((fade) => {
      const relative = fade.from - offset;
      let removed = 0;
      for (const { start, end } of collected) {
        if (start >= relative) break;
        removed += Math.min(relative, end) - start;
      }
      return removed ? { ...fade, from: fade.from - removed } : fade;
    }),
  };
}
