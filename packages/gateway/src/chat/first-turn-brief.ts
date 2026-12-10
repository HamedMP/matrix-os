import type { CanonicalCreateChatTurnRequest } from "@matrix-os/contracts";

type Parts = CanonicalCreateChatTurnRequest["parts"];

/** Limits a stored user message must meet (CanonicalChatMessageSchema): all its text parts together, and its parts. */
const TEXT_CHARS = 24_000;
const TEXT_BYTES = 96 * 1024;
const PARTS_MAX = 64;
/** The stored message is at most 128 KiB encoded; the rest of the message (ids, timestamps) fits in the margin. */
const MESSAGE_BYTES = 120 * 1024;
/** A brief shorter than this tells the agent too little to be worth sending. */
const BRIEF_MIN = 200;
const SHORTENED = "\n\n[Task brief shortened to fit this message.]";

function textLength(parts: Parts): { chars: number; bytes: number } {
  let chars = 0;
  let bytes = 0;
  for (const part of parts) {
    if (part.type !== "text") continue;
    chars += part.text.length;
    bytes += Buffer.byteLength(part.text);
  }
  return { chars, bytes };
}

/**
 * The first turn's parts with the task brief as a text part in front, shortened to the room the
 * person's own parts leave. Their parts are never changed; with too little room the brief is left out.
 */
export function withFirstTurnBrief(parts: Parts, brief: string | null): Parts {
  if (!brief || parts.length >= PARTS_MAX) return parts;
  const used = textLength(parts);
  const encoded = Buffer.byteLength(JSON.stringify(parts));
  const fits = (text: string) => used.chars + text.length <= TEXT_CHARS
    && used.bytes + Buffer.byteLength(text) <= TEXT_BYTES
    && encoded + Buffer.byteLength(JSON.stringify({ type: "text", text })) + 1 <= MESSAGE_BYTES;
  if (fits(brief)) return [{ type: "text", text: brief }, ...parts];
  // Each step keeps 80 %, so a few steps reach a length whose bytes fit as well as its characters.
  for (let length = Math.min(brief.length, TEXT_CHARS - used.chars) - SHORTENED.length; length >= BRIEF_MIN; length = Math.floor(length * 0.8)) {
    const shortened = `${brief.slice(0, length).replace(/[\uD800-\uDBFF]$/, "")}${SHORTENED}`;
    if (fits(shortened)) return [{ type: "text", text: shortened }, ...parts];
  }
  console.warn("[chat/orchestrator] Task brief left out: the first message has no room for it");
  return parts;
}
