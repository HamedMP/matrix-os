import { z } from "zod/v4";

/** Main -> page: a native menu item was clicked; `{ id, keys? }` (see main/menu.ts). */
export const STUDIO_COMMAND_CHANNEL = "studio:command";
/** Main -> page: a raw `matrixos://` link (the preload parses it again). */
export const STUDIO_DEEP_LINK_CHANNEL = "studio:deep-link";
/** Page -> main: a deep-link listener is ready; main flushes links held since cold start. */
export const STUDIO_DEEP_LINK_READY = "studio:deep-link-ready";

/** Page -> main: the theme the page shows now ("light" | "dark"), for the window's first paint and background. */
export const STUDIO_THEME_CHANNEL = "studio:theme";
/** Main -> page: a gateway app asked the host to do something (open an app, ask an agent). */
export const STUDIO_APP_INTENT_CHANNEL = "studio:app-intent";

export const AppIntentSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("open-app"), app: z.string().max(64), computer: z.string().max(64), name: z.string().max(128), path: z.string().max(512) }),
  z.strictObject({ type: z.literal("generate"), app: z.string().max(64), computer: z.string().max(64), context: z.string().max(4000) }),
  z.strictObject({ type: z.literal("navigate"), app: z.string().max(64), computer: z.string().max(64), route: z.string().max(512), context: z.string().max(4000).optional() }),
]);
export type AppIntent = z.infer<typeof AppIntentSchema>;

export const StudioCommandIdSchema = z.string().max(64).regex(/^[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)+$/);
export const StudioMenuCommandSchema = z.strictObject({
  id: StudioCommandIdSchema,
  keys: z.string().max(32).regex(/^[a-z0-9+,/[\]]+$/).optional(),
});

/**
 * A keydown init for a renderer key string ("mod+shift+d"), so a replayed menu key
 * matches the page's own bindings (platform/keys.ts matches on key and code).
 */
export function keyEventInit(keys: string, isMac: boolean): KeyboardEventInit | null {
  const parts = keys.toLowerCase().split("+");
  let key = parts.pop() ?? "";
  if (key === "") { parts.pop(); key = "+"; }
  if (!key) return null;
  const mod = parts.includes("mod");
  const ctrl = parts.includes("ctrl");
  const named: Record<string, { key: string; code: string }> = {
    enter: { key: "Enter", code: "Enter" }, tab: { key: "Tab", code: "Tab" }, f2: { key: "F2", code: "F2" },
    "[": { key: "[", code: "BracketLeft" }, "]": { key: "]", code: "BracketRight" }, ",": { key: ",", code: "Comma" }, "/": { key: "/", code: "Slash" },
  };
  const { key: eventKey, code } = named[key]
    ?? (/^[a-z]$/.test(key) ? { key, code: `Key${key.toUpperCase()}` } : /^\d$/.test(key) ? { key, code: `Digit${key}` } : { key, code: "" });
  return {
    key: eventKey,
    code,
    metaKey: isMac && mod,
    ctrlKey: ctrl || (!isMac && mod),
    shiftKey: parts.includes("shift"),
    altKey: parts.includes("alt"),
  };
}
