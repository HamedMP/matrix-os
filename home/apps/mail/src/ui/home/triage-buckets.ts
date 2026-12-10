/**
 * The Mail home's triage buckets (spec 2788 MAIL-7, §8), deterministic over
 * the synced inbox conversations only:
 * - receipts: the provider's purchases category, or a sender on the receipts allowlist;
 * - newsletters: `List-Unsubscribe`, or the provider's promotions/social/forums category;
 * - waiting on: the owner sent the newest message more than 24 h ago;
 * - needs reply: someone else sent the newest message, the owner is a recipient.
 * A conversation lands in the first bucket that matches, in that order.
 */
import type { ThreadSummary } from "../../../../_shared/office-accounts/types/mail";

export type TriageBucket = "needsReply" | "waitingOn" | "newsletters" | "receipts";
export const TRIAGE_BUCKETS: readonly TriageBucket[] = ["needsReply", "waitingOn", "newsletters", "receipts"];
export const WAITING_AFTER_MS = 24 * 60 * 60 * 1000;
/** Rows a bucket card shows before "Open all". */
export const BUCKET_PREVIEW = 3;

const NEWSLETTER_CATEGORIES = new Set(["promotions", "social", "forums"]);
const RECEIPT_DOMAINS = [
  "stripe.com", "paypal.com", "squareup.com", "shopify.com", "amazon.com", "apple.com", "itunes.com", "google.com",
  "uber.com", "lyft.com", "airbnb.com", "booking.com", "doordash.com", "deliveroo.com", "wise.com", "revolut.com",
];
const RECEIPT_LOCAL_PARTS = /^(receipts?|billing|invoices?|orders?|payments?|noreply-?receipts?)$/;

function domainOf(address: string): string {
  return address.slice(address.lastIndexOf("@") + 1).toLowerCase();
}

function isReceiptSender(address: string): boolean {
  const lower = address.toLowerCase();
  const local = lower.slice(0, lower.lastIndexOf("@"));
  const domain = domainOf(lower);
  return RECEIPT_LOCAL_PARTS.test(local) && RECEIPT_DOMAINS.some((known) => domain === known || domain.endsWith(`.${known}`));
}

export function bucketOf(thread: ThreadSummary, own: ReadonlySet<string>, now: number): TriageBucket | null {
  const from = thread.lastFrom?.address.toLowerCase();
  if (thread.categories?.includes("purchases") || (from !== undefined && isReceiptSender(from))) return "receipts";
  if (thread.bulk || thread.categories?.some((category) => NEWSLETTER_CATEGORIES.has(category))) return "newsletters";
  if (from === undefined) return null;
  if (own.has(from)) return now - Date.parse(thread.lastMessageAt) > WAITING_AFTER_MS ? "waitingOn" : null;
  const toMe = thread.participants.some((participant) => own.has(participant.address.toLowerCase()));
  return toMe ? "needsReply" : null;
}

export interface TriageSummary {
  buckets: Record<TriageBucket, ThreadSummary[]>;
  /** Conversations the counts are based on. 0 means triage has not run: show no counts and no "nothing to do". */
  basedOn: number;
}

/** Buckets over the given conversations, newest first in each. */
export function triage(threads: readonly ThreadSummary[], ownAddresses: readonly string[], now: number): TriageSummary {
  const own = new Set(ownAddresses.map((address) => address.toLowerCase()));
  const buckets: Record<TriageBucket, ThreadSummary[]> = { needsReply: [], waitingOn: [], newsletters: [], receipts: [] };
  for (const thread of threads) {
    const bucket = bucketOf(thread, own, now);
    if (bucket) buckets[bucket].push(thread);
  }
  for (const bucket of TRIAGE_BUCKETS) buckets[bucket].sort((a, b) => Date.parse(b.lastMessageAt) - Date.parse(a.lastMessageAt));
  return { buckets, basedOn: threads.length };
}

/** "6 to reply · 3 waiting · 12 newsletters." (Figma H.3). Counts come from code, never from a model. */
export function triageSentence(summary: TriageSummary): string {
  if (summary.basedOn === 0) return "";
  const { needsReply, waitingOn, newsletters } = summary.buckets;
  const parts = [
    needsReply.length === 0 ? "Nothing to reply to" : `${needsReply.length} to reply`,
    `${waitingOn.length} waiting`,
    `${newsletters.length} ${newsletters.length === 1 ? "newsletter" : "newsletters"}`,
  ];
  return `${parts.join(" · ")}.`;
}

/** "2 days" since the owner's last message, for a Waiting on row (Figma H.3). */
export function waitingAge(thread: ThreadSummary, now: number): string {
  const days = Math.max(1, Math.floor((now - Date.parse(thread.lastMessageAt)) / (24 * 60 * 60 * 1000)));
  return days === 1 ? "1 day" : `${days} days`;
}

export function greeting(now: Date): string {
  const hour = now.getHours();
  return hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}
