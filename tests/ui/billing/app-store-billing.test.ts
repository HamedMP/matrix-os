import { describe, expect, it } from "vitest";
import { APPLE_SUBSCRIPTIONS_URL, appStoreBillingView } from "../../../packages/ui/src/billing/app-store-billing.js";
import { appStoreEntitlement } from "../../fixtures/app-store-billing.js";

describe("appStoreBillingView", () => {
  it("says when a live plan renews and who bills it", () => {
    expect(appStoreBillingView(appStoreEntitlement("live"))).toEqual({
      state: "live",
      billsOwner: true,
      planLabel: "Starter",
      statusLabel: "Active",
      facts: [{ label: "Renews", value: "Jan 15, 2027" }, { label: "Billed by", value: "App Store" }],
      notice: null,
      manageLabel: "Manage subscription",
    });
  });

  it("says a cancelled plan stays active until its end date and is not charged again", () => {
    const view = appStoreBillingView(appStoreEntitlement("renewal-off"));
    expect(view).toMatchObject({ state: "live", billsOwner: true, statusLabel: "Active" });
    expect(view?.facts[0]).toEqual({ label: "Ends", value: "Jan 15, 2027" });
    expect(view?.notice).toEqual({
      tone: "neutral",
      title: "Your Starter plan ends on Jan 15, 2027",
      body: "Its renewal is off, so Apple won’t charge you again.",
    });
  });

  it("asks for a new payment method by the end of Apple's grace period", () => {
    const view = appStoreBillingView(appStoreEntitlement("grace"));
    expect(view).toMatchObject({
      state: "grace", billsOwner: true, statusLabel: "Active", manageLabel: "Update payment method",
    });
    expect(view?.facts[0]).toEqual({ label: "Payment due", value: "Jan 18, 2027" });
    expect(view?.notice).toEqual({
      tone: "warning",
      title: "Apple couldn’t renew your plan",
      body: "Update your payment method in the App Store by Jan 18, 2027 to keep Starter. Your computer keeps running until then.",
    });
  });

  it("keeps Apple as the biller while it retries a payment after the grace period", () => {
    const view = appStoreBillingView(appStoreEntitlement("paused"));
    expect(view).toMatchObject({
      state: "paused", billsOwner: true, statusLabel: "Paused", manageLabel: "Update payment method",
      facts: [{ label: "Billed by", value: "App Store" }],
    });
    expect(view?.notice).toEqual({
      tone: "warning",
      title: "Your App Store payment didn’t go through",
      body: "Your computer is paused. Update your payment method in the App Store to keep Starter.",
    });
  });

  it.each([
    ["ended", "The subscription ended."],
    ["ended-unpaid", "Apple couldn’t take the payment, so the subscription stopped."],
  ] as const)("says why an %s plan stopped, and that Apple no longer bills it", (state, why) => {
    const view = appStoreBillingView(appStoreEntitlement(state));
    expect(view).toMatchObject({ state: "ended", billsOwner: false, statusLabel: "Ended" });
    expect(view?.facts[0]).toEqual({ label: "Ended", value: "Jan 15, 2027" });
    expect(view?.notice).toEqual({
      tone: "neutral",
      title: "Your Starter plan has ended",
      body: `${why} Your computer is paused until you subscribe again.`,
    });
  });

  it("names no date or renewal it does not know", () => {
    const view = appStoreBillingView({ ...appStoreEntitlement("live"), appStore: null });
    expect(view).toMatchObject({ state: "live", notice: null, facts: [{ label: "Billed by", value: "App Store" }] });
    const grace = appStoreBillingView({ ...appStoreEntitlement("grace"), gracePeriodEndsAt: null });
    expect(grace?.notice?.body).toBe("Update your payment method in the App Store to keep Starter.");
  });

  it("leaves Stripe, support-managed, free and missing plans to their own pages", () => {
    for (const source of ["stripe", "override", "free"] as const) {
      expect(appStoreBillingView({ ...appStoreEntitlement("live"), source, appStore: null })).toBeNull();
    }
    expect(appStoreBillingView(null)).toBeNull();
    expect(appStoreBillingView(undefined)).toBeNull();
  });

  it("links to Apple's own subscriptions page", () => {
    expect(APPLE_SUBSCRIPTIONS_URL).toBe("https://apps.apple.com/account/subscriptions");
  });
});
