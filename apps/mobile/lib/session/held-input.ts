/**
 * Keys typed while a session reconnects (spec 2794 MB-V7). They are held in
 * order and sent once the socket is back, never dropped. Past 4 KiB or 256
 * frames the buffer stops accepting and the keyboard pauses with a visible
 * "Reconnecting, input paused".
 */
export const HELD_INPUT_MAX_BYTES = 4 * 1024;
export const HELD_INPUT_MAX_FRAMES = 256;

export interface HeldInput {
  frames: readonly string[];
  bytes: number;
  paused: boolean;
}

export const EMPTY_HELD_INPUT: HeldInput = { frames: [], bytes: 0, paused: false };

function utf8Length(value: string): number {
  let bytes = 0;
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/** Adds `data` if it fits. A frame that does not fit pauses input instead of being dropped silently. */
export function holdInput(held: HeldInput, data: string): { held: HeldInput; accepted: boolean } {
  if (!data) return { held, accepted: true };
  if (held.paused) return { held, accepted: false };
  const size = utf8Length(data);
  if (held.frames.length + 1 > HELD_INPUT_MAX_FRAMES || held.bytes + size > HELD_INPUT_MAX_BYTES) {
    return { held: { ...held, paused: true }, accepted: false };
  }
  return { held: { frames: [...held.frames, data], bytes: held.bytes + size, paused: false }, accepted: true };
}

/**
 * Sends held frames in order. Stops at the first frame the socket refuses and
 * keeps it and everything after it, so nothing is lost or reordered.
 */
export function replayHeldInput(held: HeldInput, send: (data: string) => boolean): HeldInput {
  let index = 0;
  while (index < held.frames.length && send(held.frames[index] as string)) index += 1;
  if (index === 0) return held;
  const frames = held.frames.slice(index);
  return { frames, bytes: frames.reduce((sum, frame) => sum + utf8Length(frame), 0), paused: false };
}
