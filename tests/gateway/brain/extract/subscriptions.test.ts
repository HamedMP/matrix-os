import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { extractSubscriptions, subscriptionTotals, parseAmount } from "../../../../packages/gateway/src/brain/extract/subscriptions.js";
import type { SourceDoc } from "../../../../packages/gateway/src/brain/extract/types.js";
import { BrainSubscriptionDataSchema } from "../../../../packages/contracts/src/brain/entities.js";

let n = 0;
const mail = (from: string, subject: string, date: string, snippet = ""): SourceDoc =>
  ({ itemId: `gmail:${++n}`, kind: "email", direction: "received", from: { address: from, name: null }, to: [], subject, date: `${date}T08:00:00.000Z`, snippet });

const months = (count: number): string[] => Array.from({ length: count }, (_, i) => {
  const year = 2025 + Math.floor(i / 12);
  return `${year}-${String((i % 12) + 1).padStart(2, "0")}-03`;
});

describe("subscription extraction (7B-L2, S-7)", () => {
  it("needs two receipts, never inventing one from a single mention", () => {
    const one = extractSubscriptions([mail("billing@netflix.com", "Your Netflix receipt", "2026-10-03", "Total: €13.99")]);
    expect(one).toEqual([]);
    const two = extractSubscriptions([
      mail("billing@netflix.com", "Your Netflix receipt", "2026-10-03", "Total: €13.99"),
      mail("info@account.netflix.com", "Your Netflix receipt", "2026-11-03", "Total: €13.99"),
    ]);
    expect(two).toHaveLength(1);
    expect(two[0]!.data).toEqual({ name: "Netflix", domain: "netflix.com", amountMinor: 1399, currency: "EUR", cadence: "monthly", nextRenewal: "2026-12-03", lastUsedAt: null });
    expect(two[0]!.evidence.map((e) => e.kind)).toEqual(["receipt", "receipt"]);
    expect(BrainSubscriptionDataSchema.parse(two[0]!.data)).toBeTruthy();
  });

  it("accepts one renewal email, and a mention that is not a receipt counts for nothing", () => {
    const found = extractSubscriptions([
      mail("no-reply@spotify.com", "Your Premium plan will renew on 14 January", "2026-12-01", "You will be charged $11.99 USD on Jan 14."),
      mail("news@spotify.com", "New releases this week", "2026-12-02", "$11.99 deals"),
    ]);
    expect(found).toHaveLength(1);
    expect(found[0]!.data).toMatchObject({ name: "Spotify", currency: "USD", amountMinor: 1199 });
    expect(found[0]!.evidence).toHaveLength(1);
  });

  it("sets lastUsedAt only from a usage signal from the same service", () => {
    const docs = [
      mail("billing@figma.com", "Receipt for your Figma payment", "2025-01-10", "Amount paid $180.00"),
      mail("billing@figma.com", "Receipt for your Figma payment", "2026-01-10", "Amount paid $180.00"),
    ];
    expect(extractSubscriptions(docs)[0]!.data).toMatchObject({ cadence: "yearly", lastUsedAt: null, nextRenewal: "2027-01-10" });
    const used = extractSubscriptions([...docs, mail("security@figma.com", "New sign-in to your Figma account", "2026-11-20")]);
    expect(used[0]!.data.lastUsedAt).toBe("2026-11-20T08:00:00.000Z");
    expect(used[0]!.evidence.map((e) => e.kind)).toContain("usage");
  });

  it("keeps at most 8 evidence items, the newest ones", () => {
    const docs = months(14).map((date) => mail("billing@netflix.com", "Your Netflix receipt", date, "Total: €13.99"));
    const [sub] = extractSubscriptions(docs);
    expect(sub!.evidence).toHaveLength(8);
    expect(sub!.evidence.map((e) => e.at.slice(0, 10))).toEqual(months(14).slice(-8));
  });

  it("totals per currency and never sums different currencies", () => {
    const totals = subscriptionTotals([
      { amountMinor: 1399, currency: "EUR", cadence: "monthly" },
      { amountMinor: 1199, currency: "USD", cadence: "monthly" },
      { amountMinor: 18000, currency: "USD", cadence: "yearly" },
      { amountMinor: null, currency: null, cadence: "unknown" },
    ]);
    expect(totals).toEqual([
      { currency: "EUR", monthlyMinor: 1399, yearlyMinor: 16788 },
      { currency: "USD", monthlyMinor: 2699, yearlyMinor: 32388 },
    ]);
  });

  it("parses common amount formats exactly, in minor units", () => {
    expect(parseAmount("Total: €13.99")).toEqual({ amountMinor: 1399, currency: "EUR" });
    expect(parseAmount("You paid 9,99 € today")).toEqual({ amountMinor: 999, currency: "EUR" });
    expect(parseAmount("Amount: 1,299.00 USD")).toEqual({ amountMinor: 129900, currency: "USD" });
    expect(parseAmount("£4.50 charged")).toEqual({ amountMinor: 450, currency: "GBP" });
    expect(parseAmount("no money here")).toBeNull();
    fc.assert(fc.property(fc.integer({ min: 0, max: 9_999_999 }), (minor) => {
      const text = `Total: $${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, "0")}`;
      return parseAmount(text)?.amountMinor === minor;
    }));
  });

  it("makes no network or model call", () => {
    const original = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => { calls += 1; throw new Error("no"); }) as typeof fetch;
    try {
      extractSubscriptions([mail("billing@netflix.com", "Your Netflix receipt", "2026-10-03", "Total: €13.99")]);
    } finally {
      globalThis.fetch = original;
    }
    expect(calls).toBe(0);
  });
});

describe("Greptile #4207 extractor fixes", () => {
  it("keeps zero-decimal currencies unscaled", () => {
    expect(parseAmount("Total: JPY 1,200")).toEqual({ amountMinor: 1200, currency: "JPY" });
    expect(parseAmount("¥980 charged")).toEqual({ amountMinor: 980, currency: "JPY" });
  });

  it("clamps month-end renewals to the last valid day", () => {
    const [sub] = extractSubscriptions([
      mail("billing@app.example", "Your receipt", "2026-12-31", "Total: $5.00"),
      mail("billing@app.example", "Your receipt", "2027-01-31", "Total: $5.00"),
    ]);
    expect(sub!.data.nextRenewal).toBe("2027-02-28");
  });

  it("uses a renewal's amount over a single unrelated receipt", () => {
    const [sub] = extractSubscriptions([
      mail("store@service.example", "Your receipt", "2026-11-02", "Total: $99.00"),
      mail("billing@service.example", "Your plan renews on 3 January", "2026-12-20", "You will be charged $12.00"),
    ]);
    expect(sub!.data.amountMinor).toBe(1200);
  });
});

describe("Greptile #4207 second review: newest history wins", () => {
  it("keeps a newer renewal after hundreds of older emails", () => {
    const old = Array.from({ length: 600 }, (_, i) => mail("billing@stream.example", "Your receipt", new Date(Date.UTC(2020, 0, 1) + i * 86_400_000).toISOString().slice(0, 10), "Total: $9.00"));
    const renewal = mail("billing@stream.example", "Your plan renews on 9 January", "2026-12-20", "You will be charged $12.00");
    const [sub] = extractSubscriptions([...old, renewal]);
    expect(sub!.data.nextRenewal).toBe("2027-01-09");
    expect(sub!.evidence.at(-1)!.kind).toBe("renewal");
  });
});
