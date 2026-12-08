// @vitest-environment jsdom

import React from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../shell/src/lib/posthog-client.js", () => ({ capturePostHogEvent: vi.fn(), capturePostHogLog: vi.fn(), getShellFeatureFlagSource: () => undefined }));

async function loadBillingSection() {
  vi.resetModules();
  vi.doMock("@clerk/nextjs", () => ({
    useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_123", has: () => false }),
    useUser: () => ({ user: { publicMetadata: {} } }),
  }));
  const { resetMatrixBillingAccessCacheForTests } = await import("../../shell/src/hooks/useMatrixBillingAccess.js");
  resetMatrixBillingAccessCacheForTests();
  const { AppProviders } = await import("../../shell/src/app/providers.js");
  const { BillingSection } = await import("../../shell/src/components/settings/sections/BillingSection.js");
  return function Billing() {
    return <AppProviders><BillingSection /></AppProviders>;
  };
}

function mockFreeStatus(portalAvailable: boolean, idleSleepMinutes = 60) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (path) =>
    Response.json(path === "/billing/offers?view=free-sleep" ? {
      free: { state: "unavailable", region: "eu", idleSleepMinutes },
      catalog: "current",
      observedAt: "2026-12-08T10:00:00Z",
    } : {
      access: { runtimeProxyAllowed: true, reason: "active" },
      trialOffer: { eligible: false, durationDays: 3 },
      entitlement: {
        source: "free",
        planSlug: "matrix_free",
        status: "active",
        maxRuntimeSlots: 1,
        includedRuntimeSlots: 1,
        addonRuntimeSlots: 0,
        allowedPlanSlugs: [],
        allowedSelections: [],
        portalAvailable,
        billingInterval: null,
        gracePeriodEndsAt: null,
        trialStartedAt: null,
        trialEndsAt: null,
        trialConvertedAt: null,
        firstTrialPaymentFailedAt: null,
        effectiveFrom: "2026-11-20T00:00:00.000Z",
        effectiveUntil: null,
        updatedAt: "2026-11-20T00:00:00.000Z",
      },
    }),
  );
}

describe("Settings > Billing on the Free plan", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState({}, "", "/");
  });

  it("describes the Free plan to a free owner instead of a paid subscription (ENG-520)", async () => {
    mockFreeStatus(false);
    const { FREE_PLAN_COPY } = await import("../../packages/contracts/src/free-plan-copy.js");
    const Billing = await loadBillingSection();

    render(<Billing />);

    expect(await screen.findByRole("heading", { name: "Free" })).toBeTruthy();
    expect(screen.getByText(FREE_PLAN_COPY.summary)).toBeTruthy();
    expect(await screen.findByText(FREE_PLAN_COPY.sleep)).toBeTruthy();
    expect(screen.getByText(FREE_PLAN_COPY.morePlans)).toBeTruthy();
    // No self-serve free-to-paid upgrade exists yet, so a free owner sees no upgrade action (ENG-520).
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(screen.queryByText(/upgrade|change plan|always.on|pricing|paid plan/i)).toBeNull();
    for (const paidOnly of [/matrix_free/, /Managed subscription/, /Canceling/, /billing portal/i, /if you have paid/]) {
      expect(screen.queryByText(paidOnly)).toBeNull();
    }
  });

  it("shows six hours from the server with the Studio client flag off", async () => {
    mockFreeStatus(false, 360);
    const Billing = await loadBillingSection();
    render(<Billing />);
    expect(await screen.findByText(/sleeps after 6 hours without use/)).toBeTruthy();
    expect(screen.queryByText(/sleeps after 60 minutes/)).toBeNull();
  });

  it("keeps a former paid owner's receipts link on the Free plan, with no plan actions (ENG-520)", async () => {
    mockFreeStatus(true);
    const Billing = await loadBillingSection();

    render(<Billing />);

    expect(await screen.findByRole("button", { name: "View receipts" })).toBeTruthy();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.queryByText(/upgrade|change plan|always.on|pricing|paid plan|Canceling|add-ons/i)).toBeNull();
  });
});
