import type { LiveControlSettings } from "@matrix-os/contracts/live-control";

/** How a host reads and saves the owner's Live Control settings. */
export interface LiveControlSettingsClient {
  load(signal: AbortSignal): Promise<unknown>;
  /** Resolves with the saved settings; rejects with `LiveControlSettingsConflict` when they changed elsewhere. */
  save(settings: LiveControlSettings, signal: AbortSignal): Promise<unknown>;
}

export class LiveControlSettingsConflict extends Error {
  constructor() { super("Live Control settings changed elsewhere"); this.name = "LiveControlSettingsConflict"; }
}
