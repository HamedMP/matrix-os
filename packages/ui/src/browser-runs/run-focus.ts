import { useSyncExternalStore } from "react";

/** A chosen run, numbered so asking for the same run again is a new request. */
/** A chosen run, numbered so asking again is a new request. `runId` null: the open Chat has no active run. */
export interface RunRequest { runId: string | null; seq: number }

/** A one-value store with a bounded listener set: a chosen run travels to a surface that has no route parameter. */
function runSlot() {
  const MAX_LISTENERS = 32;
  let value: RunRequest | null = null;
  let seq = 0;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    if (listeners.size >= MAX_LISTENERS) listeners.delete(listeners.values().next().value!);
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  };
  return {
    set(runId: string | null): void {
      seq += 1;
      value = { runId, seq };
      for (const listener of listeners) listener();
    },
    use(): RunRequest | null {
      return useSyncExternalStore(subscribe, () => value, () => null);
    },
  };
}

/**
 * The run a Watch, Steps or Take control asked to show: the Browser runs tab, and the Browser when the run
 * drives its window (FollowedRunGate).
 */
const watched = runSlot();
export function focusBrowserRun(runId: string): void { watched.set(runId); }
export function useFocusedBrowserRun(): string | null { return watched.use()?.runId ?? null; }

/**
 * The run Chat's Review asked the right panel's Agent browser tab to follow (Figma 84.3). Separate from
 * the watched run, so reviewing never turns an open Browser into the run's view.
 */
const reviewed = runSlot();
export function showRunInAgentPanel(runId: string | null): void { reviewed.set(runId); }
export function useAgentPanelRun(): RunRequest | null { return reviewed.use(); }

/** A validated http/https URL published by "Open in Browser" (84.6), since Studio tab params cannot carry URLs. */
export interface BrowserUrlRequest {
  url: string;
  computerId: string;
  seq: number;
}

const MAX_URL_LISTENERS = 32;
const BROWSER_URL_REQUEST_TTL_MS = 10_000;
let pendingUrl: BrowserUrlRequest | null = null;
let pendingUrlExpiresAt = 0;
let pendingUrlTimer: ReturnType<typeof setTimeout> | null = null;
let urlSeq = 0;
const urlListeners = new Set<() => void>();

function clearPendingUrlTimer(): void {
  if (pendingUrlTimer !== null) {
    clearTimeout(pendingUrlTimer);
    pendingUrlTimer = null;
  }
}

function notifyUrlListeners(): void {
  for (const listener of urlListeners) listener();
}

export function requestBrowserUrl(url: string, computerId: string): void {
  clearPendingUrlTimer();
  urlSeq += 1;
  const seq = urlSeq;
  pendingUrl = { url, computerId, seq };
  pendingUrlExpiresAt = Date.now() + BROWSER_URL_REQUEST_TTL_MS;
  pendingUrlTimer = setTimeout(() => {
    pendingUrlTimer = null;
    if (pendingUrl?.seq !== seq) return;
    pendingUrl = null;
    pendingUrlExpiresAt = 0;
    notifyUrlListeners();
  }, BROWSER_URL_REQUEST_TTL_MS);
  notifyUrlListeners();
}

export function consumeRequestedBrowserUrl(seq: number): void {
  if (pendingUrl?.seq !== seq) return;
  clearPendingUrlTimer();
  pendingUrl = null;
  pendingUrlExpiresAt = 0;
  notifyUrlListeners();
}

function getPendingBrowserUrl(): BrowserUrlRequest | null {
  if (pendingUrl && Date.now() >= pendingUrlExpiresAt) {
    clearPendingUrlTimer();
    pendingUrl = null;
    pendingUrlExpiresAt = 0;
  }
  return pendingUrl;
}

export function useRequestedBrowserUrl(): BrowserUrlRequest | null {
  return useSyncExternalStore(
    (listener) => {
      if (urlListeners.size >= MAX_URL_LISTENERS) urlListeners.delete(urlListeners.values().next().value!);
      urlListeners.add(listener);
      return () => { urlListeners.delete(listener); };
    },
    getPendingBrowserUrl,
    () => null,
  );
}

/** A one-line Browser notice (ui-review: an Open in Browser page that couldn't open, and why), numbered per notice. */
export interface BrowserNotice { message: string; seq: number }

const MAX_NOTICE_LISTENERS = 32;
let browserNotice: BrowserNotice | null = null;
let noticeSeq = 0;
const noticeListeners = new Set<() => void>();

function notifyNoticeListeners(): void {
  for (const listener of noticeListeners) listener();
}

/** The Browser publishes; each host shows it in its own notification stack (Web shell stack, Electron toasts). */
export function publishBrowserNotice(message: string): void {
  noticeSeq += 1;
  browserNotice = { message, seq: noticeSeq };
  notifyNoticeListeners();
}

/** Clears the notice once shown, unless a newer one replaced it. */
export function dismissBrowserNotice(seq: number): void {
  if (browserNotice?.seq !== seq) return;
  browserNotice = null;
  notifyNoticeListeners();
}

export function useBrowserNotice(): BrowserNotice | null {
  return useSyncExternalStore((listener) => {
    if (noticeListeners.size >= MAX_NOTICE_LISTENERS) noticeListeners.delete(noticeListeners.values().next().value!);
    noticeListeners.add(listener);
    return () => { noticeListeners.delete(listener); };
  }, () => browserNotice, () => null);
}
