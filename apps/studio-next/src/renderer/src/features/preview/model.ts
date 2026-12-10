import { create } from "zustand";
import { readPersisted, writePersisted } from "@/platform/persist";

/**
 * Right panel · Preview (Figma 3b.15 `3062:17329`): the dev server of the computer you work on,
 * beside the terminal. One remembered address per computer, so switching tabs between computers
 * shows each one's own app.
 */
const SAVE_KEY = "preview.v1";
const MAX_COMPUTERS = 32;
const SLOT = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** `localhost:5173/x` and friends: a dev server on that computer (Figma's "dev server" hint). */
export function isDevServer(url: string): boolean {
  const parsed = URL.parse(url);
  return parsed !== null && /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])$/i.test(parsed.hostname);
}

/** Saved addresses, validated: http(s) only, bounded, one per computer slot. */
export function restoreUrls(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [slot, url] of Object.entries(value as Record<string, unknown>).slice(0, MAX_COMPUTERS)) {
    if (SLOT.test(slot) && typeof url === "string" && url.length <= 2048 && /^https?:\/\//i.test(url)) out[slot] = url;
  }
  return out;
}

interface PreviewState {
  urls: Record<string, string>;
  setUrl(computer: string, url: string): void;
}

export const usePreview = create<PreviewState>((set, get) => ({
  urls: restoreUrls(readPersisted(SAVE_KEY)),
  setUrl(computer, url) {
    if (!SLOT.test(computer) || get().urls[computer] === url) return;
    const urls = Object.fromEntries(Object.entries({ ...get().urls, [computer]: url }).slice(-MAX_COMPUTERS));
    set({ urls });
    writePersisted(SAVE_KEY, urls);
  },
}));
