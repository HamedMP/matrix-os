/**
 * Small, bounded window-local persistence for shell state (last theme, open tabs, collapsed
 * groups). localStorage is synchronous, so the first paint can use it before any network call.
 * Every value is versioned by key and validated by the caller; a failure only costs the restore.
 */
const PREFIX = "studio-next:";
/** Hard cap per value; shell state is small, so anything larger is a bug, not data to keep. */
const MAX_BYTES = 256 * 1024;

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch (error: unknown) {
    // Opaque origins and some sandboxes throw on access; the app still runs, it just forgets.
    console.warn("[studio] local storage unavailable", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}

export function readPersisted(key: string): unknown {
  const store = storage();
  if (!store) return undefined;
  try {
    const raw = store.getItem(PREFIX + key);
    return raw === null ? undefined : (JSON.parse(raw) as unknown);
  } catch (error: unknown) {
    console.warn(`[studio] dropping unreadable saved ${key}`, error instanceof Error ? error.name : "UnknownError");
    try { store.removeItem(PREFIX + key); } catch (removeError: unknown) { console.warn("[studio] local storage remove failed", removeError instanceof Error ? removeError.name : "UnknownError"); }
    return undefined;
  }
}

export function writePersisted(key: string, value: unknown): void {
  const store = storage();
  if (!store) return;
  try {
    const raw = JSON.stringify(value);
    if (raw.length > MAX_BYTES) {
      console.warn(`[studio] not saving ${key}: ${raw.length} bytes is over the cap`);
      return;
    }
    store.setItem(PREFIX + key, raw);
  } catch (error: unknown) {
    console.warn(`[studio] couldn't save ${key}`, error instanceof Error ? error.name : "UnknownError");
  }
}

/** Coalesces bursts of writes (a drag, a stream of tab updates) into one write per frame-ish window. */
export function debouncedWriter(key: string, waitMs = 250): (value: unknown) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: unknown;
  const flush = () => {
    timer = undefined;
    writePersisted(key, pending);
  };
  if (typeof window !== "undefined") window.addEventListener("pagehide", () => { if (timer) { clearTimeout(timer); flush(); } });
  return (value) => {
    pending = value;
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, waitMs);
  };
}
