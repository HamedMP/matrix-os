import { VoicePreferencesSchema, type VoicePreferences, type VoicePreferencesPatch } from "@matrix-os/contracts/voice-preferences";
import { z } from "zod/v4";

// swarm-stub: `client.voice.preferences` from WS-2. Renderers adapt their transport.
export type VoicePreferencesUpdateResult =
  | { status: "saved"; preferences: VoicePreferences }
  | { status: "conflict"; current: VoicePreferences }
  | { status: "failed" };

export interface VoicePreferencesClient {
  /** Which account/computer this client talks to; saves announce it so other scopes ignore them. */
  readonly scope?: string;
  get(signal: AbortSignal): Promise<VoicePreferences>;
  update(patch: VoicePreferencesPatch, revision: number, signal: AbortSignal): Promise<VoicePreferencesUpdateResult>;
}

const ConflictSchema = z.object({ error: z.literal("conflict"), current: VoicePreferencesSchema });

/** Fetch-based client for Web; Electron passes its API client's request function. */
export function createFetchVoicePreferencesClient({ baseUrl, fetchImpl = (input, init) => fetch(input, { ...init, signal: init.signal ?? AbortSignal.timeout(10_000) }) }: {
  baseUrl: string; fetchImpl?: (input: string, init: RequestInit) => Promise<Response>;
}): VoicePreferencesClient {
  const url = `${baseUrl.replace(/\/+$/, "")}/api/voice/preferences`;
  return {
    async get(signal) {
      const response = await fetchImpl(url, { headers: { Accept: "application/json" }, signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) });
      if (!response.ok) throw new Error(`voice preferences ${response.status}`);
      return VoicePreferencesSchema.parse(await response.json());
    },
    async update(patch, revision, signal) {
      const response = await fetchImpl(url, {
        method: "PATCH", body: JSON.stringify(patch),
        headers: { Accept: "application/json", "Content-Type": "application/json", "If-Match": String(revision) },
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      });
      if (response.status === 409) {
        const conflict = ConflictSchema.safeParse(await response.json());
        return conflict.success ? { status: "conflict", current: conflict.data.current } : { status: "failed" };
      }
      if (!response.ok) return { status: "failed" };
      return { status: "saved", preferences: VoicePreferencesSchema.parse(await response.json()) };
    },
  };
}
