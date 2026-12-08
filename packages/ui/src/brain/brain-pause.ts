import { useSyncExternalStore } from "react";
import { brainErrorCopy, type BrainSettings } from "@matrix-os/contracts/brain";
import { BrainRequestError, type BrainClient } from "./brain-client.js";

export interface BrainPauseState {
  /** Null until loaded (or when settings are unavailable): the control is hidden, never guessed. */
  settings: BrainSettings | null;
  pending: boolean;
  error: string | null;
}

/**
 * Pause and resume (S-3), shared by every open Brain surface. The toggle applies at once and
 * reconciles with the server's revision; a lost race (409) takes the server's current settings, and
 * a `brain.paused` event from another surface updates this one.
 */
export class BrainPauseStore {
  private state: BrainPauseState = { settings: null, pending: false, error: null };
  private readonly listeners = new Set<() => void>();

  constructor(private readonly client: Pick<BrainClient, "settings">, private readonly now: () => number = Date.now) {}

  getState = (): BrainPauseState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private set(patch: Partial<BrainPauseState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  async load(): Promise<void> {
    try {
      this.set({ settings: await this.client.settings.get(), error: null });
    } catch (error: unknown) {
      if (!(error instanceof BrainRequestError)) console.warn("[brain] settings unavailable:", error instanceof Error ? error.name : typeof error);
    }
  }

  async toggle(): Promise<void> {
    const before = this.state.settings;
    if (!before || this.state.pending) return;
    const pausing = !before.paused;
    this.set({
      pending: true, error: null,
      settings: { ...before, paused: pausing, pausedAt: pausing ? new Date(this.now()).toISOString() : null },
    });
    try {
      const next = pausing ? await this.client.settings.pause(before.revision) : await this.client.settings.resume(before.revision);
      this.set({ settings: next, pending: false });
    } catch (error: unknown) {
      if (error instanceof BrainRequestError && error.code === "conflict") {
        // Another surface changed it first: show what the server has now.
        this.set({ pending: false });
        await this.load();
        return;
      }
      this.set({ settings: before, pending: false, error: brainErrorCopy(error instanceof BrainRequestError ? error.code : undefined) });
    }
  }

  /** A `brain.paused` event; older revisions than the one shown are ignored. */
  applyEvent(payload: { paused: boolean; revision: number }, at: string): void {
    const current = this.state.settings;
    if (current && payload.revision <= current.revision) return;
    this.set({ settings: { paused: payload.paused, pausedAt: payload.paused ? current?.pausedAt ?? at : null, revision: payload.revision } });
  }

  dismissError(): void {
    if (this.state.error) this.set({ error: null });
  }
}

export function useBrainPause(store: BrainPauseStore): BrainPauseState {
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}
