import type { SharedBrowserInputAction } from '@matrix-os/contracts';

type Request = (method: string, params: Record<string, unknown>, signal: AbortSignal) => Promise<Record<string, any>>;
const MODIFIER_BITS = { alt: 1, ctrl: 2, meta: 4, shift: 8 } as const;
const NAMED_KEYS: Record<string, { key: string; code: string; keyCode: number; text?: string }> = {
  enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' }, tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  escape: { key: 'Escape', code: 'Escape', keyCode: 27 }, backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  delete: { key: 'Delete', code: 'Delete', keyCode: 46 }, space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 }, arrowdown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 }, arrowright: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  home: { key: 'Home', code: 'Home', keyCode: 36 }, end: { key: 'End', code: 'End', keyCode: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', keyCode: 33 }, pagedown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
};
const WHEEL_STEP = 120;
/** Used when the page reports no viewport, so the wheel still lands on it. */
const FALLBACK_VIEWPORT = { width: 800, height: 600 };

function describeKey(key: string) {
  const named = NAMED_KEYS[key];
  if (named) return named;
  const digit = /^[0-9]$/.test(key);
  return { key, code: digit ? `Digit${key}` : `Key${key.toUpperCase()}`, keyCode: key.toUpperCase().charCodeAt(0), text: key };
}

/**
 * Sends one validated input action to the attached page. The caller has already
 * checked the observation and run the page-side guard; this only translates.
 * A key is pressed and released in one call so a lost link cannot hold it down.
 */
export async function dispatchSharedBrowserInput(input: Exclude<SharedBrowserInputAction, { action: 'capture' }>, viewport: { width: number; height: number }, request: Request, signal: AbortSignal): Promise<void> {
  if (input.action === 'insert_text') { await request('Input.insertText', { text: input.text }, signal); return; }
  if (input.action === 'scroll') {
    const width = viewport.width > 0 ? viewport.width : FALLBACK_VIEWPORT.width;
    const height = viewport.height > 0 ? viewport.height : FALLBACK_VIEWPORT.height;
    await request('Input.dispatchMouseEvent', { type: 'mouseWheel', x: Math.round(width / 2), y: Math.round(height / 2),
      deltaX: 0, deltaY: (input.direction === 'down' ? 1 : -1) * input.steps * WHEEL_STEP }, signal);
    return;
  }
  const modifiers = (input.modifiers ?? []).reduce((bits, name) => bits | MODIFIER_BITS[name], 0);
  const described = describeKey(input.key);
  // With Ctrl, Alt or Meta held the key is a shortcut, not a character.
  const text = (modifiers & ~MODIFIER_BITS.shift) === 0 ? described.text : undefined;
  const event = { key: described.key, code: described.code, windowsVirtualKeyCode: described.keyCode, nativeVirtualKeyCode: described.keyCode, modifiers };
  try { await request('Input.dispatchKeyEvent', { type: text === undefined ? 'rawKeyDown' : 'keyDown', ...event, ...(text === undefined ? {} : { text }) }, signal); }
  finally { await request('Input.dispatchKeyEvent', { type: 'keyUp', ...event }, AbortSignal.timeout(2000)); }
}
