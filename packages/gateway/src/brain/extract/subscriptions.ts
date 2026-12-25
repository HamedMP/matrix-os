import {
  BRAIN_ENTITY_EVIDENCE_MAX, type BrainCadence, type BrainEvidenceKind, type BrainSubscriptionTotals,
} from "@matrix-os/contracts/brain";
import { type ExtractedEntity, type SourceDoc, newest, pushNewest, registrableDomain } from "./types.js";

export interface SubscriptionData {
  name: string;
  domain: string;
  amountMinor: number | null;
  currency: string | null;
  cadence: BrainCadence;
  nextRenewal: string | null;
  lastUsedAt: string | null;
}
export type ExtractedSubscription = ExtractedEntity<"subscription", SubscriptionData>;

const RECEIPT = /\b(receipt|invoice|payment (?:received|confirmation|successful)|your payment|amount paid|thanks? for your payment|billing statement|order confirmation)\b/i;
const RENEWAL = /\b(renews?|renewal|renewing|will be charged|upcoming (?:payment|charge)|auto-?renew(?:s|al)?)\b/i;
const USAGE = /\b(new sign-?in|new login|signed in|sign-?in (?:alert|notice)|(?:weekly|monthly) (?:summary|activity|recap)|activity summary)\b/i;

const SYMBOLS: Record<string, string> = { "$": "USD", "US$": "USD", "€": "EUR", "£": "GBP", "¥": "JPY" };
const CODES = "USD|EUR|GBP|CHF|SEK|NOK|DKK|CAD|AUD|NZD|JPY|PLN|CZK|HUF|INR|BRL|MXN";
const NUMBER = String.raw`(\d{1,3}(?:[,.\s]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)`;
const AMOUNT_PATTERNS: ReadonlyArray<{ re: RegExp; currency: (m: RegExpExecArray) => string; number: (m: RegExpExecArray) => string }> = [
  { re: new RegExp(String.raw`(US\$|[$€£¥])\s?${NUMBER}(?:\s?(${CODES})\b)?`), currency: (m) => m[3] ?? SYMBOLS[m[1]!]!, number: (m) => m[2]! },
  { re: new RegExp(String.raw`\b(${CODES})\s?${NUMBER}`), currency: (m) => m[1]!, number: (m) => m[2]! },
  { re: new RegExp(String.raw`${NUMBER}\s?(${CODES})\b`), currency: (m) => m[2]!, number: (m) => m[1]! },
  { re: new RegExp(String.raw`${NUMBER}\s?([€$£])`), currency: (m) => SYMBOLS[m[2]!]!, number: (m) => m[1]! },
];

/** First money amount in the text, exactly, in minor units. Never converts currencies. */
export function parseAmount(text: string): { amountMinor: number; currency: string } | null {
  let best: { index: number; amountMinor: number; currency: string } | null = null;
  for (const pattern of AMOUNT_PATTERNS) {
    const match = pattern.re.exec(text);
    if (!match || (best && best.index <= match.index)) continue;
    const currency = pattern.currency(match);
    const minor = toMinor(pattern.number(match), ZERO_DECIMAL.has(currency) ? 0 : 2);
    if (minor === null) continue;
    best = { index: match.index, amountMinor: minor, currency };
  }
  return best ? { amountMinor: best.amountMinor, currency: best.currency } : null;
}

/** Currencies with no minor unit: their amounts are stored as whole units. */
const ZERO_DECIMAL = new Set(["JPY", "KRW", "CLP", "ISK", "VND", "UGX", "PYG"]);

function toMinor(raw: string, digits: 0 | 2): number | null {
  const compact = raw.replace(/\s/g, "");
  const decimal = /[.,](\d{1,2})$/.exec(compact);
  const whole = (decimal ? compact.slice(0, decimal.index) : compact).replace(/[.,]/g, "");
  if (!/^\d+$/.test(whole)) return null;
  if (digits === 0) return Number.isSafeInteger(Number(whole)) ? Number(whole) : null;
  const cents = decimal ? Number(decimal[1]!.padEnd(2, "0")) : 0;
  const value = Number(whole) * 100 + cents;
  return Number.isSafeInteger(value) ? value : null;
}

type Classified = { doc: SourceDoc; domain: string; kind: BrainEvidenceKind; amount: { amountMinor: number; currency: string } | null; date: string };

function classify(doc: SourceDoc): Classified | null {
  if (doc.kind !== "email" || doc.direction !== "received") return null;
  const domain = registrableDomain(doc.from.address);
  if (!domain) return null;
  const text = `${doc.subject} ${doc.snippet}`;
  if (USAGE.test(doc.subject)) return { doc, date: doc.date, domain, kind: "usage", amount: null };
  const amount = parseAmount(text);
  if (RECEIPT.test(doc.subject) && amount) return { doc, date: doc.date, domain, kind: /invoice/i.test(doc.subject) ? "invoice" : "receipt", amount };
  if (RENEWAL.test(text)) return { doc, date: doc.date, domain, kind: "renewal", amount };
  return null;
}

const DAY = 86_400_000;
const MAX_DOMAINS = 5_000;
const MAX_ITEMS_PER_DOMAIN = 500;

function cadenceOf(dates: readonly string[], text: string): BrainCadence {
  if (dates.length >= 2) {
    const gaps = dates.slice(1).map((date, i) => (Date.parse(date) - Date.parse(dates[i]!)) / DAY).sort((a, b) => a - b);
    const median = gaps[Math.floor(gaps.length / 2)]!;
    if (median >= 5 && median <= 9) return "weekly";
    if (median >= 26 && median <= 35) return "monthly";
    if (median >= 340 && median <= 390) return "yearly";
  }
  if (/\b(annual|yearly|per year|\/\s?year)\b/i.test(text)) return "yearly";
  if (/\b(monthly|per month|\/\s?month)\b/i.test(text)) return "monthly";
  return "unknown";
}

function addCadence(isoDate: string, cadence: BrainCadence): string | null {
  const date = new Date(`${isoDate.slice(0, 10)}T00:00:00.000Z`);
  if (cadence === "weekly") {
    date.setUTCDate(date.getUTCDate() + 7);
    return date.toISOString().slice(0, 10);
  }
  if (cadence !== "monthly" && cadence !== "yearly") return null;
  // Month-end and leap days clamp to the last valid day instead of overflowing into the next month.
  const year = date.getUTCFullYear() + (cadence === "yearly" ? 1 : date.getUTCMonth() === 11 ? 1 : 0);
  const month = cadence === "yearly" ? date.getUTCMonth() : (date.getUTCMonth() + 1) % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(date.getUTCDate(), lastDay))).toISOString().slice(0, 10);
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** "renew on 14 January" / "on Jan 14": the next such date on or after the email. */
function renewalDate(text: string, sentAt: string): string | null {
  const month = String.raw`(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)`;
  const match = new RegExp(String.raw`\b(\d{1,2})\s+${month}\b`, "i").exec(text) ?? new RegExp(String.raw`\b${month}\s+(\d{1,2})\b`, "i").exec(text);
  if (!match) return null;
  const [dayText, monthText] = /^\d/.test(match[1]!) ? [match[1]!, match[2]!] : [match[2]!, match[1]!];
  const monthIndex = MONTHS.findIndex((name) => name.startsWith(monthText.toLowerCase().slice(0, 3)));
  const day = Number(dayText);
  if (monthIndex < 0 || day < 1 || day > 31) return null;
  const sent = new Date(sentAt);
  let candidate = new Date(Date.UTC(sent.getUTCFullYear(), monthIndex, day));
  if (candidate.getUTCMonth() !== monthIndex) return null;
  if (candidate.getTime() < Date.UTC(sent.getUTCFullYear(), sent.getUTCMonth(), sent.getUTCDate())) {
    candidate = new Date(Date.UTC(sent.getUTCFullYear() + 1, monthIndex, day));
  }
  return candidate.toISOString().slice(0, 10);
}

function displayName(domain: string): string {
  const label = domain.split(".")[0]!;
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/**
 * Subscriptions from receipts and renewal emails (spec A-1, 7B-L2). A subscription needs two
 * receipts for the same amount, or one renewal email; a single mention is never enough.
 * `lastUsedAt` is set only from a usage email from the same service.
 */
export function extractSubscriptions(docs: readonly SourceDoc[]): ExtractedSubscription[] {
  const byDomain = new Map<string, Classified[]>();
  for (const doc of docs) {
    const item = classify(doc);
    if (!item) continue;
    const list = byDomain.get(item.domain);
    if (list) {
      pushNewest(list, item, MAX_ITEMS_PER_DOMAIN);
    } else if (byDomain.size < MAX_DOMAINS) {
      // Bounded: past the cap, new services wait for the next pass; each keeps its newest history.
      byDomain.set(item.domain, [item]);
    }
  }
  const found: ExtractedSubscription[] = [];
  for (const [domain, items] of [...byDomain].sort(([a], [b]) => a.localeCompare(b))) {
    items.splice(0, items.length, ...newest(items, MAX_ITEMS_PER_DOMAIN));
    const charges = items.filter((item) => item.kind === "receipt" || item.kind === "invoice");
    const renewals = items.filter((item) => item.kind === "renewal");
    const usage = items.filter((item) => item.kind === "usage");
    // The amount seen most often among charges; charges for other amounts are other purchases.
    const counts = new Map<string, Classified[]>();
    for (const charge of charges) {
      const key = `${charge.amount!.currency}:${charge.amount!.amountMinor}`;
      counts.set(key, [...(counts.get(key) ?? []), charge]);
    }
    const recurring = [...counts.values()].sort((a, b) => b.length - a.length || b.at(-1)!.doc.date.localeCompare(a.at(-1)!.doc.date))[0] ?? [];
    if (recurring.length < 2 && renewals.length === 0) continue;
    const latestRenewal = renewals.at(-1);
    // A charge amount counts only when it recurs; otherwise the renewal email's amount is the price.
    const amount = (recurring.length >= 2 ? recurring[0]?.amount : null) ?? latestRenewal?.amount ?? null;
    const evidenceItems = [...(recurring.length >= 2 ? recurring : []), ...renewals, ...usage].sort((a, b) => a.doc.date.localeCompare(b.doc.date));
    const cadence = cadenceOf(recurring.map((item) => item.doc.date), items.map((item) => `${item.doc.subject} ${item.doc.snippet}`).join(" "));
    const fromRenewal = latestRenewal ? renewalDate(`${latestRenewal.doc.subject} ${latestRenewal.doc.snippet}`, latestRenewal.doc.date) : null;
    const lastCharge = recurring.at(-1)?.doc.date;
    found.push({
      kind: "subscription",
      key: `subscription:${domain}`,
      data: {
        name: displayName(domain), domain,
        amountMinor: amount?.amountMinor ?? null, currency: amount?.currency ?? null,
        cadence,
        nextRenewal: fromRenewal ?? (lastCharge ? addCadence(lastCharge, cadence) : null),
        lastUsedAt: usage.at(-1)?.doc.date ?? null,
      },
      evidence: evidenceItems.slice(-BRAIN_ENTITY_EVIDENCE_MAX).map((item) => ({ itemId: item.doc.itemId, kind: item.kind, at: item.doc.date })),
    });
  }
  return found;
}

/** Monthly and yearly totals per currency (A-1); different currencies are never added together. */
export function subscriptionTotals(subs: ReadonlyArray<Pick<SubscriptionData, "amountMinor" | "currency" | "cadence">>): BrainSubscriptionTotals {
  const totals = new Map<string, { monthlyMinor: number; yearlyMinor: number }>();
  for (const sub of subs) {
    if (sub.amountMinor === null || !sub.currency || sub.cadence === "unknown") continue;
    const yearly = sub.cadence === "weekly" ? sub.amountMinor * 52 : sub.cadence === "monthly" ? sub.amountMinor * 12 : sub.amountMinor;
    const monthly = sub.cadence === "yearly" ? Math.round(sub.amountMinor / 12) : sub.cadence === "weekly" ? Math.round((sub.amountMinor * 52) / 12) : sub.amountMinor;
    const entry = totals.get(sub.currency) ?? { monthlyMinor: 0, yearlyMinor: 0 };
    entry.monthlyMinor += monthly;
    entry.yearlyMinor += yearly;
    totals.set(sub.currency, entry);
  }
  return [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([currency, value]) => ({ currency, ...value }));
}
