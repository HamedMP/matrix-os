// Renderer → main window theming (Hamed P0, bugs/electron-studio-hosted-apps.md item 11). The native
// window frame, background and system controls follow the applied Settings → Appearance mode instead of
// the OS, so a dark app never sits in a light window.
import { z } from "zod/v4";

const HEX = /^#[\da-f]{6}$/i;

export const WINDOW_APPEARANCE_INVOKE = {
  "window:set-appearance": {
    request: z.strictObject({
      mode: z.enum(["light", "dark"]),
      background: z.string().regex(HEX),
      /** The per-device translucent sidebar (macOS app only): the native sidebar material shows through. Absent: off. */
      vibrancy: z.boolean().optional(),
    }),
    /** `vibrancy`: whether the material is on now (false off macOS, whatever was asked). */
    response: z.strictObject({ ok: z.boolean(), vibrancy: z.boolean() }),
  },
} as const;

export type WindowAppearance = z.infer<(typeof WINDOW_APPEARANCE_INVOKE)["window:set-appearance"]["request"]>;

/** A painted CSS color (`rgb()`, `rgba()`, `#rgb`, `#rrggbb`) as `#rrggbb`; null for anything else. */
export function cssColorToHex(value: string): string | null {
  const text = value.trim().toLowerCase();
  if (HEX.test(text)) return text;
  const short = /^#([\da-f])([\da-f])([\da-f])$/.exec(text);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*[\d.]+\s*)?\)$/.exec(text);
  if (!rgb) return null;
  const channels = rgb.slice(1, 4).map(Number);
  if (channels.some((channel) => channel > 255)) return null;
  return `#${channels.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}
