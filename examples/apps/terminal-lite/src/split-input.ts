/** MAX_APP_OS_SEND_BYTES: the JSON of one sent frame, in UTF-8 bytes. */
export const MAX_SEND_BYTES = 63 * 1024;
/** `send` gives no sign of back pressure, and a stream closes when about 1 MiB waits. */
export const MAX_PASTE_FRAMES = 8;

const ENVELOPE_BYTES = JSON.stringify({ type: "input", data: "" }).length;
const encoder = new TextEncoder();

/**
 * Splits typed or pasted text into frames that fit, never inside a character.
 * Null when it needs more than MAX_PASTE_FRAMES, without reading the rest.
 */
export function splitInput(text: string, maxBytes = MAX_SEND_BYTES): string[] | null {
  // Every character costs at least one byte.
  if (text.length > MAX_PASTE_FRAMES * (maxBytes - ENVELOPE_BYTES)) return null;
  const parts: string[] = [];
  let part = "";
  let bytes = ENVELOPE_BYTES;
  for (const character of text) {
    // JSON spends six bytes on ESC and other control characters.
    const size = encoder.encode(JSON.stringify(character)).length - 2;
    if (part && bytes + size > maxBytes) {
      parts.push(part);
      if (parts.length === MAX_PASTE_FRAMES) return null;
      part = "";
      bytes = ENVELOPE_BYTES;
    }
    part += character;
    bytes += size;
  }
  if (part) parts.push(part);
  return parts;
}
