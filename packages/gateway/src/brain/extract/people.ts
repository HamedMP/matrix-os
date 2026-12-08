import { BRAIN_ENTITY_EVIDENCE_MAX } from "@matrix-os/contracts/brain";
import type { ExtractedEntity, SourceDoc } from "./types.js";

export interface PersonData {
  name: string;
  email: string | null;
  relation: string | null;
  sentCount: number;
}
export type ExtractedPerson = ExtractedEntity<"person", PersonData>;

/** Messages you sent to someone before they count as a person you know (S-2c). */
export const PERSON_MIN_SENT = 3;
const AUTOMATED = /^(no-?reply|do-?not-?reply|notifications?|mailer-daemon|postmaster|support|billing|info|hello|team)([+.-]|@|$)/i;

function nameFrom(address: string, name: string | null): string {
  const clean = name?.replace(/["<>]/g, "").trim();
  if (clean) return clean.slice(0, 120);
  const local = address.split("@")[0]!.replace(/[._-]+/g, " ").trim();
  return local.replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 120) || address.slice(0, 120);
}

/** People you write to: at least three sent messages, excluding automated and your own addresses. */
export function extractPeople(docs: readonly SourceDoc[], options: { ownAddresses?: readonly string[] } = {}): ExtractedPerson[] {
  const own = new Set((options.ownAddresses ?? []).map((address) => address.toLowerCase()));
  const byAddress = new Map<string, { names: string[]; docs: SourceDoc[] }>();
  for (const doc of docs) {
    if (doc.kind !== "email" || doc.direction !== "sent") continue;
    own.add(doc.from.address.toLowerCase());
    for (const recipient of doc.to) {
      const address = recipient.address.trim().toLowerCase();
      if (!address.includes("@") || address.length > 254) continue;
      const entry = byAddress.get(address) ?? { names: [], docs: [] };
      if (recipient.name) entry.names.push(recipient.name);
      if (!entry.docs.includes(doc)) entry.docs.push(doc);
      byAddress.set(address, entry);
    }
  }
  const people: ExtractedPerson[] = [];
  for (const [address, entry] of [...byAddress].sort(([a], [b]) => a.localeCompare(b))) {
    if (own.has(address) || AUTOMATED.test(address) || entry.docs.length < PERSON_MIN_SENT) continue;
    const sorted = [...entry.docs].sort((a, b) => a.date.localeCompare(b.date));
    people.push({
      kind: "person",
      key: `person:${address}`,
      data: { name: nameFrom(address, entry.names.at(-1) ?? null), email: address, relation: null, sentCount: entry.docs.length },
      evidence: sorted.slice(-BRAIN_ENTITY_EVIDENCE_MAX).map((doc) => ({ itemId: doc.itemId, kind: "sent_mail" as const, at: doc.date })),
    });
  }
  return people;
}
