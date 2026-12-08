import { invoke, onEvent } from "../../lib/operator";
import { useConnection } from "../../stores/connection";

/**
 * Detached embeds kept alive across a presentation switch (Desktop ↔ Studio,
 * #4137). A tab's pane unmounts when the presentation changes; its native view
 * is parked here by tab key instead of closed, and the next mount of the same
 * tab re-attaches it, so the page keeps its unsaved state. Bounded: at most
 * EMBED_PARK_MAX views for EMBED_PARK_TTL_MS each, and an account or computer
 * change closes them all.
 */
export const EMBED_PARK_TTL_MS = 60_000;
export const EMBED_PARK_MAX = 8;

export type ParkedEmbedState = "loading" | "ready" | "auth-required" | "host-offline" | "access-ended" | "needs-recheck" | "failed";

interface ParkedEmbed {
  embedId: string;
  /** What the view was opened for (kind, target, computer, sign-in); a different open never reuses it. */
  openKey: string;
  state: ParkedEmbedState;
  timer: ReturnType<typeof setTimeout>;
  offState: () => void;
}

const parked = new Map<string, ParkedEmbed>();
let unsubscribeConnection: (() => void) | null = null;

function closeEmbed(embedId: string): void {
  void invoke("embed:close", { embedId }).catch((error: unknown) => {
    console.warn("[embeds] parked view close failed:", error instanceof Error ? error.name : "UnknownError");
  });
}

function drop(key: string): ParkedEmbed | null {
  const entry = parked.get(key);
  if (!entry) return null;
  parked.delete(key);
  clearTimeout(entry.timer);
  entry.offState();
  if (parked.size === 0) {
    unsubscribeConnection?.();
    unsubscribeConnection = null;
  }
  return entry;
}

/** Closes and forgets a parked view, if any. */
export function releaseParkedEmbed(key: string): void {
  const entry = drop(key);
  if (entry) closeEmbed(entry.embedId);
}

export function releaseAllParkedEmbeds(): void {
  for (const key of [...parked.keys()]) releaseParkedEmbed(key);
}

export function parkedEmbedKeys(): string[] {
  return [...parked.keys()];
}

export function parkedEmbedCount(): number {
  return parked.size;
}

export function parkEmbed(key: string, embedId: string, openKey: string, state: ParkedEmbedState): void {
  releaseParkedEmbed(key);
  const entry: ParkedEmbed = {
    embedId,
    openKey,
    state,
    timer: setTimeout(() => releaseParkedEmbed(key), EMBED_PARK_TTL_MS),
    offState: () => undefined,
  };
  entry.offState = onEvent("embed:state", (payload) => {
    if (payload.embedId === embedId) entry.state = payload.state;
  });
  parked.set(key, entry);
  while (parked.size > EMBED_PARK_MAX) {
    const oldest = parked.keys().next().value;
    if (oldest === undefined) break;
    releaseParkedEmbed(oldest);
  }
  if (!unsubscribeConnection) {
    // Another account or computer never gets this one's pages back.
    unsubscribeConnection = useConnection.subscribe((current, previous) => {
      if (current.runtimeSlot !== previous.runtimeSlot || current.authGeneration !== previous.authGeneration) releaseAllParkedEmbeds();
    });
  }
}

/** The parked view for `key` when it was opened for exactly `openKey`; any other parked view there is closed. */
export function takeParkedEmbed(key: string, openKey: string): { embedId: string; state: ParkedEmbedState } | null {
  const entry = parked.get(key);
  if (!entry) return null;
  if (entry.openKey !== openKey) {
    releaseParkedEmbed(key);
    return null;
  }
  drop(key);
  return { embedId: entry.embedId, state: entry.state };
}
