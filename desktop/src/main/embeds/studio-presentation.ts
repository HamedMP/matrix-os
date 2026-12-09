// Main side of the native app theme transport (Studio v2 D41). The embed
// service keeps the last presentation per app embed here; each app view reads
// it back and re-sends it whenever its document is replaced (reload, retry,
// navigation), so the theme is in place before the app paints.
import {
  STUDIO_PRESENTATION_EVENT,
  sanitizeStudioPresentation,
  type StudioPresentation,
} from "../../shared/studio-presentation";
import { MAX_TOTAL_EMBEDS } from "./embed-manager";

/** Live embed records plus app opens still waiting for sign-in. */
export const MAX_STORED_PRESENTATIONS = MAX_TOTAL_EMBEDS * 2;

export class EmbedPresentationStore {
  private readonly entries = new Map<string, StudioPresentation>();

  constructor(private readonly max = MAX_STORED_PRESENTATIONS) {}

  /** Stores a re-validated copy; false when the payload is not a safe presentation. */
  set(embedId: string, presentation: StudioPresentation): boolean {
    const safe = sanitizeStudioPresentation(presentation);
    if (!safe) return false;
    this.entries.delete(embedId);
    this.entries.set(embedId, safe);
    while (this.entries.size > this.max) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    return true;
  }

  get(embedId: string): StudioPresentation | undefined {
    return this.entries.get(embedId);
  }

  delete(embedId: string): void {
    this.entries.delete(embedId);
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}

interface PresentationContents {
  isDestroyed(): boolean;
  send(channel: string, payload: unknown): void;
  on(event: "dom-ready" | "did-navigate", listener: () => void): unknown;
}

/**
 * Wires one app view's webContents: every new document gets the current
 * presentation. Returns the send function the embed manager calls when the
 * renderer changes the presentation.
 */
export function attachStudioPresentation(
  contents: PresentationContents,
  read: () => StudioPresentation | undefined,
): () => void {
  const send = (): void => {
    const presentation = read();
    if (!presentation || contents.isDestroyed()) return;
    try {
      contents.send(STUDIO_PRESENTATION_EVENT, presentation);
    } catch (error: unknown) {
      console.warn("[studio-presentation] send failed:", error instanceof Error ? error.name : "UnknownError");
    }
  };
  // did-navigate reaches the new document early; dom-ready is the guarantee
  // that its preload listener exists before page scripts finish.
  contents.on("did-navigate", send);
  contents.on("dom-ready", send);
  return send;
}
