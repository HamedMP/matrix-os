import { useSyncExternalStore, type ComponentType } from "react";
import type { VoiceOpen } from "@matrix-os/contracts/discovery";

/**
 * The voice module's in-interview surface (mic, waveform, captions), connected with a
 * ticket Discover already opened. Discover never touches audio itself.
 * swarm-stub: voice surface from WS-14 (registered by the voice kit; absent means typing only)
 */
export interface DiscoveryVoiceSurfaceProps {
  open: VoiceOpen;
  /** The socket is up; Discover then speaks the current question. */
  onConnected: () => void;
  /** The person stopped voice, or the session ended or failed. */
  /** `unsentAnswer`: a typed answer (mic denied) the voice module had not accepted before closing. */
  onClose: (reason: "stopped" | "ended" | "failed", detail?: { unsentAnswer?: string }) => void;
}
export type DiscoveryVoiceSurface = ComponentType<DiscoveryVoiceSurfaceProps>;

let surface: DiscoveryVoiceSurface | null = null;
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };

/** One surface; the latest registration wins and its unregister only removes itself. */
export function registerDiscoveryVoiceSurface(next: DiscoveryVoiceSurface): () => void {
  surface = next;
  emit();
  return () => {
    if (surface !== next) return;
    surface = null;
    emit();
  };
}

export function useDiscoveryVoiceSurface(): DiscoveryVoiceSurface | null {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => surface, () => null);
}
