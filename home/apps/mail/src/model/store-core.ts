/**
 * The shared core of the Mail store: the state holder, the account and
 * provider registry, injected clock and timers, and the debounced cache
 * writer. The feature modules (lists, triage, drafts) receive this context.
 */
import type { MailAccount, MailProvider } from "../../../_shared/office-accounts/types/mail";
import { defaultMailLogger, type MailError, type MailLogger } from "./errors";
import type { MailState } from "./types";

export interface MailAccountEntry {
  account: MailAccount;
  provider: MailProvider;
}

export interface MailTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  setInterval(callback: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

export interface MailStoreOptions {
  accounts: MailAccountEntry[];
  now?: () => number;
  /** The owner's zone for dates in queries and quotes. Defaults to the runtime zone. */
  timeZone?: string;
  logger?: MailLogger;
  timers?: MailTimers;
  /** Threads per provider page, 1 to 50. */
  pageSize?: number;
  /** Quiet time after the last edit before a draft is saved. */
  autosaveMs?: number;
  /** Quiet time before changed summaries are written to the cache. */
  cacheFlushMs?: number;
  /** Mark a thread read when it is opened. Default true. */
  markReadOnOpen?: boolean;
}

export const DEFAULT_AUTOSAVE_MS = 1500;
export const DEFAULT_CACHE_FLUSH_MS = 2000;
export const MAX_LISTENERS = 100;

export interface StoreContext {
  get(): MailState;
  /** Applies an update; listeners run only when the state object changes. */
  set(update: (state: MailState) => MailState): void;
  subscribe(listener: () => void): () => void;
  entry(accountId: string): MailAccountEntry | undefined;
  entries(): MailAccountEntry[];
  setEntries(entries: MailAccountEntry[]): void;
  now(): number;
  timeZone: string;
  log: MailLogger;
  timers: MailTimers;
  pageSize: number;
  autosaveMs: number;
  markReadOnOpen: boolean;
  /** Shows an error banner. */
  fail(error: MailError): void;
  isDisposed(): boolean;
  dispose(): void;
}

function runtimeTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch (error: unknown) {
    if (error instanceof RangeError) return "UTC";
    throw error;
  }
}

const globalTimers: MailTimers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  setInterval: (callback, ms) => setInterval(callback, ms),
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

export function createStoreContext(initial: MailState, options: MailStoreOptions): StoreContext {
  let state = initial;
  let disposed = false;
  let entries = [...options.accounts];
  const listeners: Array<() => void> = [];
  const log = options.logger ?? defaultMailLogger;
  const timers = options.timers ?? globalTimers;

  const ctx: StoreContext = {
    get: () => state,
    set(update) {
      if (disposed) return;
      const next = update(state);
      if (next === state) return;
      state = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      if (listeners.length >= MAX_LISTENERS) throw new RangeError("Too many Mail store listeners");
      listeners.push(listener);
      return () => {
        const index = listeners.indexOf(listener);
        if (index >= 0) listeners.splice(index, 1);
      };
    },
    entry: (accountId) => entries.find((entry) => entry.account.id === accountId),
    entries: () => entries,
    setEntries(next) {
      entries = [...next];
    },
    now: options.now ?? (() => Date.now()),
    timeZone: options.timeZone ?? runtimeTimeZone(),
    log,
    timers,
    pageSize: Math.min(50, Math.max(1, Math.floor(options.pageSize ?? 25))),
    autosaveMs: options.autosaveMs ?? DEFAULT_AUTOSAVE_MS,
    markReadOnOpen: options.markReadOnOpen ?? true,
    fail(error) {
      ctx.set((s) => ({ ...s, error }));
    },
    isDisposed: () => disposed,
    dispose() {
      disposed = true;
      listeners.length = 0;
    },
  };
  return ctx;
}
