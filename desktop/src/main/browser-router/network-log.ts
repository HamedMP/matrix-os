/**
 * C3 network log for routed tabs (spec 2787 20.4): the last 500 requests per
 * computer route, each marked with the computer it went through. Kept only in
 * memory in the main process; URLs are capped.
 */
export const NETWORK_LOG_CAP = 500;
const URL_CAP = 2048;

export interface NetworkLogEntry {
  at: number;
  method: string;
  url: string;
  /** HTTP status, or null when the request failed before a response. */
  status: number | null;
  error?: string;
  resourceType?: string;
  /** The computer slot whose route carried the request. */
  via: string;
}

export interface NetworkLog {
  add(entry: Omit<NetworkLogEntry, "via">): void;
  list(): NetworkLogEntry[];
  clear(): void;
}

export function createNetworkLog(via: string, cap = NETWORK_LOG_CAP): NetworkLog {
  let entries: NetworkLogEntry[] = [];
  return {
    add(entry) {
      entries.push({ ...entry, url: entry.url.slice(0, URL_CAP), method: entry.method.slice(0, 16), via });
      if (entries.length > cap) entries = entries.slice(entries.length - cap);
    },
    list: () => entries.slice(),
    clear() { entries = []; },
  };
}

/** The slice of Electron's `session.webRequest` the log listens to. */
export interface RoutedWebRequestLike {
  onCompleted(listener: (details: { method: string; url: string; statusCode: number; resourceType?: string; timestamp: number }) => void): void;
  onErrorOccurred(listener: (details: { method: string; url: string; error: string; resourceType?: string; timestamp: number }) => void): void;
}

export function watchNetwork(webRequest: RoutedWebRequestLike, log: NetworkLog): void {
  webRequest.onCompleted((details) => log.add({ at: details.timestamp, method: details.method, url: details.url, status: details.statusCode, ...(details.resourceType ? { resourceType: details.resourceType } : {}) }));
  webRequest.onErrorOccurred((details) => log.add({ at: details.timestamp, method: details.method, url: details.url, status: null, error: details.error.slice(0, 120), ...(details.resourceType ? { resourceType: details.resourceType } : {}) }));
}
