import { describe, expect, it } from "vitest";
import {
  lastUsedLabel, nextRenewal, renewalsByMonth, renewingWithin, safeCancelLink, totalsByCurrency, type Subscription,
} from "../../../../home/apps/brain-subscriptions/src/model";

const sub = (over: Partial<Subscription>): Subscription => ({
  id: over.name ?? "x", name: "Netflix", amountMinor: 1399, currency: "EUR", cadence: "monthly", renewsOn: "2026-12-14",
  remindDaysBefore: 3, cancelUrl: "", usedOn: null, ...over,
});

describe("subscriptions model", () => {
  it("totals per currency and never sums across currencies", () => {
    const totals = totalsByCurrency([
      sub({ name: "a", amountMinor: 1399 }), sub({ name: "b", amountMinor: 1099 }),
      sub({ name: "c", amountMinor: 5999, cadence: "yearly" }), sub({ name: "d", amountMinor: 999, currency: "USD" }),
    ]);
    expect(totals).toEqual([
      { currency: "EUR", monthlyMinor: 2498, monthlyCount: 2, yearlyMinor: 5999, yearlyCount: 1 },
      { currency: "USD", monthlyMinor: 999, monthlyCount: 1, yearlyMinor: 0, yearlyCount: 0 },
    ]);
    expect(totalsByCurrency([])).toEqual([]);
  });

  it("rolls a past renewal forward by its cadence, clamping month ends", () => {
    expect(nextRenewal("2026-12-14", "monthly", "2026-12-08")).toBe("2026-12-14");
    expect(nextRenewal("2026-10-31", "monthly", "2026-12-08")).toBe("2026-12-31");
    expect(nextRenewal("2026-01-31", "monthly", "2026-02-02")).toBe("2026-02-28");
    expect(nextRenewal("2025-03-02", "yearly", "2026-12-08")).toBe("2027-03-02");
  });

  it("lists renewals within a window and groups them by month", () => {
    const subs = [sub({ name: "Netflix", renewsOn: "2026-12-14" }), sub({ name: "Gym", renewsOn: "2027-01-01" }), sub({ name: "Domain", cadence: "yearly", renewsOn: "2027-03-02" })];
    expect(renewingWithin(subs, "2026-12-08", 14).map((s) => s.name)).toEqual(["Netflix"]);
    expect(renewalsByMonth(subs, "2026-12-08", 120).map((g) => [g.month, g.items.map((i) => i.sub.name)])).toEqual([
      ["2026-12", ["Netflix"]], ["2027-01", ["Gym"]], ["2027-03", ["Domain"]],
    ]);
  });

  it("shows Last used only with evidence", () => {
    expect(lastUsedLabel(sub({ usedOn: null }), "2026-12-08")).toBe("—");
    expect(lastUsedLabel(sub({ usedOn: "2026-12-08" }), "2026-12-08")).toBe("Today");
    expect(lastUsedLabel(sub({ usedOn: "2026-10-05" }), "2026-12-08")).toBe("64 days ago");
  });

  it("links a cancel page only when it is https and credential-free", () => {
    expect(safeCancelLink("https://www.netflix.com/cancelplan")).toEqual({ kind: "link", href: "https://www.netflix.com/cancelplan", domain: "www.netflix.com" });
    expect(safeCancelLink("http://netflix.com/cancel")).toEqual({ kind: "domain", domain: "netflix.com" });
    expect(safeCancelLink("https://user:pw@netflix.com/x")).toEqual({ kind: "domain", domain: "netflix.com" });
    expect(safeCancelLink("javascript:alert(1)")).toBeNull();
    expect(safeCancelLink("")).toBeNull();
  });
});
