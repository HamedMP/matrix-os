/**
 * Keys typed while a session reconnects (spec 2794 MB-V7). During a short
 * reconnect (under 5 s) they are held in order and sent once, when the socket
 * is back. Past 5 s they are dropped with "N keystrokes were not sent" and
 * never arrive late. The 5 s run from the moment the socket dropped, so a key
 * typed late in an outage gets no window of its own. Past 4 KiB or 256 frames
 * the buffer stops accepting and the keyboard pauses with a visible
 * "Reconnecting, input paused".
 */
export const HELD_INPUT_MAX_BYTES = 4 * 1024;
export const HELD_INPUT_MAX_FRAMES = 256;
/** Held keys older than this outage are never sent. */
export const HELD_INPUT_WINDOW_MS = 5_000;

export interface HeldInput {
  frames: readonly string[];
  /** Per frame: whether it is a byte-valued xterm report (sent with sendBinary). */
  binary: readonly boolean[];
  bytes: number;
  paused: boolean;
  /**
   * When this outage began: the socket dropped, or (before the drop was
   * noticed) it refused a key. The 5 s window runs from here, not from the
   * first held key. Null while connected.
   */
  since: number | null;
  /** Keystrokes dropped because the outage outlasted the window. */
  dropped: number;
  /**
   * This outage outlasted the window: later keys in it are dropped (counted)
   * too, so only the tail of what the user typed can never arrive.
   */
  closed: boolean;
}

export const EMPTY_HELD_INPUT: HeldInput = { frames: [], binary: [], bytes: 0, paused: false, since: null, dropped: 0, closed: false };

/** The socket dropped. Later drops in the same outage (failed retries) keep the first one's clock. */
export function startOutage(held: HeldInput, now: number): HeldInput {
  return held.since !== null || held.closed ? held : { ...held, since: now };
}

/**
 * The device writes again, so the outage is over and the next one gets its own
 * window. Keys still inside the window stay, with their clock, until they are
 * sent; if the window passed on the way back they are dropped here.
 */
export function reopenHeldInput(held: HeldInput, now: number = Date.now()): HeldInput {
  const current = expireHeldInput(held, now);
  if (current.frames.length > 0) return current;
  return current.closed || current.since !== null ? { ...current, closed: false, since: null } : current;
}

function utf8Length(value: string): number {
  let bytes = 0;
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/** Adds `data` if it fits. A frame that does not fit pauses input instead of being dropped silently. */
export function holdInput(held: HeldInput, data: string, now: number = Date.now(), binary = false): { held: HeldInput; accepted: boolean } {
  if (!data) return { held, accepted: true };
  const current = expireHeldInput(held, now);
  if (current.closed) return { held: { ...current, dropped: current.dropped + 1 }, accepted: false };
  if (current.paused) return { held: current, accepted: false };
  const size = utf8Length(data);
  if (current.frames.length + 1 > HELD_INPUT_MAX_FRAMES || current.bytes + size > HELD_INPUT_MAX_BYTES) {
    return { held: { ...current, paused: true }, accepted: false };
  }
  return {
    held: { ...current, frames: [...current.frames, data], binary: [...current.binary, binary], bytes: current.bytes + size, paused: false, since: current.since ?? now },
    accepted: true,
  };
}

/** Drops held keys once the outage has lasted past the window; they are counted, never sent. */
export function expireHeldInput(held: HeldInput, now: number): HeldInput {
  if (held.since === null || now - held.since < HELD_INPUT_WINDOW_MS) return held;
  return lapseHeldInput(held);
}

/** The outage outlasted the window: held keys are dropped and counted, and so is anything typed until this device writes again. */
export function lapseHeldInput(held: HeldInput): HeldInput {
  if (held.closed && held.frames.length === 0 && held.since === null) return held;
  return { frames: [], binary: [], bytes: 0, paused: false, since: null, dropped: held.dropped + held.frames.length, closed: true };
}

/** This device lost the writer lease: held keys could reach a prompt another device changed, so they are dropped and counted. The outage ends with it. */
export function discardHeldInput(held: HeldInput): HeldInput {
  if (held.frames.length === 0) return held.closed || held.since !== null ? { ...held, closed: false, since: null } : held;
  return { ...EMPTY_HELD_INPUT, dropped: held.dropped + held.frames.length };
}

export function droppedNotice(held: HeldInput): string | null {
  if (held.dropped === 0) return null;
  return held.dropped === 1 ? "1 keystroke was not sent" : `${held.dropped} keystrokes were not sent`;
}

/**
 * Sends held frames in order. Stops at the first frame the socket refuses and
 * keeps it and everything after it, so nothing is lost or reordered.
 */
export function replayHeldInput(held: HeldInput, send: (data: string, binary: boolean) => boolean, now: number = Date.now()): HeldInput {
  const current = expireHeldInput(held, now);
  let index = 0;
  while (index < current.frames.length && send(current.frames[index] as string, current.binary[index] === true)) index += 1;
  if (index === 0) return current;
  const frames = current.frames.slice(index);
  return {
    ...current,
    frames,
    binary: current.binary.slice(index),
    bytes: frames.reduce((sum, frame) => sum + utf8Length(frame), 0),
    paused: false,
    since: frames.length > 0 ? current.since : null,
  };
}
