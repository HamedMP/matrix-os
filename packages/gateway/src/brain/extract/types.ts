/**
 * What a source hands the deterministic extractors (spec S-2, S-7): headers and a bounded snippet,
 * never a full body or an attachment. Extractors are pure: no I/O, no model, no network.
 */
export interface SourceAddress {
  address: string;
  name: string | null;
}

export interface SourceDoc {
  /** Stable source item id (for evidence), e.g. `gmail:<messageId>`. */
  itemId: string;
  kind: "email" | "calendar" | "note";
  direction: "received" | "sent";
  from: SourceAddress;
  to: readonly SourceAddress[];
  subject: string;
  /** ISO timestamp. */
  date: string;
  /** At most 1,200 characters (S-2). */
  snippet: string;
}

/** An extractor's proposal; stored as a candidate until the owner confirms it. */
export interface ExtractedEntity<Kind extends string, Data> {
  kind: Kind;
  /** Stable per owner, so a rerun updates the same candidate instead of adding another. */
  key: string;
  data: Data;
  evidence: Array<{ itemId: string; kind: import("@matrix-os/contracts/brain").BrainEvidenceKind; at: string }>;
}

export const SNIPPET_MAX_CHARS = 1_200;

/** The registrable domain of an email address: `info@account.netflix.co.uk` → `netflix.co.uk`. */
export function registrableDomain(address: string): string | null {
  const at = address.lastIndexOf("@");
  if (at < 0) return null;
  const host = address.slice(at + 1).trim().toLowerCase().replace(/\.$/, "");
  if (!/^[a-z0-9.-]{3,253}$/.test(host) || !host.includes(".")) return null;
  const labels = host.split(".").filter(Boolean);
  if (labels.length < 2) return null;
  const secondLevel = labels.at(-2)!;
  const twoPart = labels.length >= 3 && /^(co|com|net|org|gov|ac|edu)$/.test(secondLevel) && labels.at(-1)!.length === 2;
  return labels.slice(twoPart ? -3 : -2).join(".");
}

/** Bounded history that keeps the newest entries: trims to `cap` (by date) whenever it reaches twice that. */
export function pushNewest<T extends { date: string }>(list: T[], item: T, cap: number): void {
  list.push(item);
  if (list.length >= cap * 2) {
    list.sort((a, b) => a.date.localeCompare(b.date));
    list.splice(0, list.length - cap);
  }
}

/** The newest `cap` entries, oldest first. */
export function newest<T extends { date: string }>(list: readonly T[], cap: number): T[] {
  return [...list].sort((a, b) => a.date.localeCompare(b.date)).slice(-cap);
}
