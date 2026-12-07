/**
 * "Later" on the update notice is remembered per computer and release pair,
 * so relaunching the app does not ask again until the pair changes.
 */
const STORAGE_KEY = "matrix.runtime-compatibility.dismissed.v1";
const MAX_KEYS_PER_COMPUTER = 16;
const MAX_COMPUTERS = 8;

type Dismissals = Record<string, string[]>;

function read(): Dismissals {
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(STORAGE_KEY);
  } catch (error) {
    console.warn("[runtime-compatibility] dismissals unreadable:", error instanceof Error ? error.name : "UnknownError");
    return {};
  }
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    console.warn("[runtime-compatibility] dismissals corrupt:", error instanceof Error ? error.name : "UnknownError");
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const result: Dismissals = {};
  for (const [slot, keys] of Object.entries(parsed as Record<string, unknown>).slice(-MAX_COMPUTERS)) {
    if (!Array.isArray(keys)) continue;
    result[slot] = keys.filter((key): key is string => typeof key === "string" && key.length <= 512).slice(-MAX_KEYS_PER_COMPUTER);
  }
  return result;
}

export function readDismissedNotices(runtimeSlot: string): string[] {
  return read()[runtimeSlot] ?? [];
}

export function rememberDismissedNotice(runtimeSlot: string, key: string): void {
  const all = read();
  const keys = all[runtimeSlot] ?? [];
  if (keys.includes(key)) return;
  delete all[runtimeSlot];
  all[runtimeSlot] = [...keys, key].slice(-MAX_KEYS_PER_COMPUTER);
  const bounded = Object.fromEntries(Object.entries(all).slice(-MAX_COMPUTERS));
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(bounded));
  } catch (error) {
    console.warn("[runtime-compatibility] dismissal not saved:", error instanceof Error ? error.name : "UnknownError");
  }
}
