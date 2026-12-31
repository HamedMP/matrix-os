// @vitest-environment jsdom

import React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answerBillingStatus, appStoreBillingStatus, type AppStorePlanFixture } from "../fixtures/app-store-billing.js";
import { mockBrowserTimeZone } from "../helpers/browser-timezone.js";

const posthogClientMock = vi.hoisted(() => ({
  capturePostHogEvent: vi.fn(),
  capturePostHogLog: vi.fn(),
}));

vi.mock("../../shell/src/lib/posthog-client.js", () => posthogClientMock);
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_app_store", has: () => false }),
  useUser: () => ({ user: { publicMetadata: {} } }),
}));

const { BillingSection } = await import("../../shell/src/components/settings/sections/BillingSection.js");
const { resetMatrixBillingAccessCacheForTests } = await import("../../shell/src/hooks/useMatrixBillingAccess.js");

const STRIPE_TEXT = /billing portal|receipts|add-ons|change plan|linked billing customer|in stripe|checkout/i;
const APPLE_SUBSCRIPTIONS = "https://apps.apple.com/account/subscriptions";

function answerStatus(status: ReturnType<typeof appStoreBillingStatus>) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => new Response(JSON.stringify(answerBillingStatus(String(input), status)), {
    status: 200,
    headers: { "content-type": "application/json" },
  }));
}

function renderBilling(state: AppStorePlanFixture, props: React.ComponentProps<typeof BillingSection> = {}) {
  const fetchMock = answerStatus(appStoreBillingStatus(state));
  return { fetchMock, ...render(<BillingSection {...props} />) };
}

describe("web Billing for an App Store plan", () => {
  beforeEach(() => {
    mockBrowserTimeZone("Europe/Berlin");
    window.history.replaceState({}, "", "/");
    resetMatrixBillingAccessCacheForTests();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("asks for the billing source and shows the plan read-only with Apple's page", async () => {
    const { fetchMock, container } = renderBilling("live");

    expect(await screen.findByRole("heading", { name: "Starter" })).toBeTruthy();
    const requested = new URL(String(fetchMock.mock.calls[0]?.[0]), "https://app.matrix-os.com");
    expect(requested.pathname).toBe("/billing/status");
    expect(requested.searchParams.get("entitlementSourceVersion")).toBe("2");
    expect(screen.getByText("Billed by the App Store, manage it on your iPhone or iPad.")).toBeTruthy();
    expect(screen.getByText("Renews")).toBeTruthy();
    expect(screen.getByText("Jan 15, 2027")).toBeTruthy();
    const manage = screen.getByRole("link", { name: "Manage subscription" });
    expect(manage.getAttribute("href")).toBe(APPLE_SUBSCRIPTIONS);
    expect(manage.getAttribute("rel")).toContain("noopener");
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(container.textContent).not.toMatch(STRIPE_TEXT);
  });

  it("shows the end date once renewal is off", async () => {
    const { container } = renderBilling("renewal-off");

    expect(await screen.findByText("Your Starter plan ends on Jan 15, 2027")).toBeTruthy();
    expect(screen.getByText("Ends")).toBeTruthy();
    expect(screen.queryByText("Renews")).toBeNull();
    expect(container.textContent).not.toMatch(STRIPE_TEXT);
  });

  it("asks for a new payment method in the App Store during the grace period", async () => {
    const { container } = renderBilling("grace");

    expect(await screen.findByText("Apple couldn’t renew your plan")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Update payment method" }).getAttribute("href")).toBe(APPLE_SUBSCRIPTIONS);
    expect(container.textContent).not.toMatch(STRIPE_TEXT);
  });

  it.each(["settings", "provisioning", "device-setup"] as const)(
    "never offers checkout while Apple retries the payment (%s)",
    async (mode) => {
      const { container } = renderBilling("paused", { mode });

      expect(await screen.findByText("Your App Store payment didn’t go through")).toBeTruthy();
      expect(screen.getByRole("link", { name: "Update payment method" }).getAttribute("href")).toBe(APPLE_SUBSCRIPTIONS);
      expect(screen.getByRole("button", { name: "Check again" })).toBeTruthy();
      expect(screen.queryByTestId("billing-configurator-layout")).toBeNull();
      expect(container.textContent).not.toMatch(STRIPE_TEXT);
    },
  );

  it("says an ended plan ended and lets the owner choose a plan here", async () => {
    renderBilling("ended", { mode: "provisioning" });

    expect(await screen.findByText("Your Starter plan has ended")).toBeTruthy();
    expect(screen.getByTestId("billing-configurator-layout")).toBeTruthy();
    expect(screen.queryByText("Billed by the App Store, manage it on your iPhone or iPad.")).toBeNull();
    expect(screen.queryByRole("button", { name: /portal|receipts/i })).toBeNull();
  });

  it("does not call an ended plan active for an owner who may take the free plan", async () => {
    answerStatus({
      ...appStoreBillingStatus("ended"),
      access: { runtimeProxyAllowed: true, reason: "active" },
    });
    const { container } = render(<BillingSection />);

    expect(await screen.findByText("Your Starter plan has ended")).toBeTruthy();
    expect(screen.queryByText("Active")).toBeNull();
    expect(container.textContent).not.toMatch(STRIPE_TEXT);
  });

  it("keeps the support-managed page for a real override", async () => {
    const status = appStoreBillingStatus("live");
    if (!status.entitlement) throw new Error("fixture has no entitlement");
    answerStatus({ ...status, entitlement: { ...status.entitlement, source: "override", appStore: null } });
    render(<BillingSection />);

    await waitFor(() => expect(screen.getByRole("button", { name: "Open billing portal" })).toBeTruthy());
    expect(screen.getAllByText(/no linked billing customer/)).toHaveLength(4);
    expect(screen.queryByText(/App Store/)).toBeNull();
  });
});
