const mockUseSettingsBilling = jest.fn();
const mockOpenPortal = jest.fn();

jest.mock("@/lib/queries/use-settings-billing", () => ({
  useSettingsBilling: () => mockUseSettingsBilling(),
}));
// Without billing status v2, iOS shows the plan as v1 reads it; App Store owners are in app-store-billing.test.tsx.
jest.mock("@/lib/queries/use-app-store-billing", () => ({
  useAppStoreBilling: () => ({ status: null, isPending: false }),
}));
jest.mock("@/components/purchase/AppStoreBilling", () => ({ AppStoreBilling: () => null }));

import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { Linking, Platform } from "react-native";

import { FREE_PLAN_COPY } from "@matrix-os/contracts/free-plan-copy";
import BillingSettingsScreen from "../app/settings-detail/billing";

const PRICING_URL = "https://matrix-os.com/pricing";
const PORTAL_URL = "https://billing.stripe.test/session";

const overrideEntitlement = {
  source: "override",
  planSlug: "matrix_builder",
  status: "active",
  portalAvailable: true,
  billingInterval: null,
};

const runtimeAllowed = { runtimeProxyAllowed: true, reason: "active" };

function settingsBillingState(portalAvailable: boolean) {
  return {
    billing: {
      entitlement: { ...overrideEntitlement, portalAvailable },
      access: runtimeAllowed,
    },
    isPending: false,
    isError: false,
    openPortal: mockOpenPortal,
    isOpeningPortal: false,
  };
}

describe("billing settings", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockOpenPortal.mockResolvedValue(PORTAL_URL);
    mockUseSettingsBilling.mockReturnValue(settingsBillingState(true));
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe.each(["ios", "android"] as const)("in the %s store build", (os) => {
    beforeEach(() => {
      jest.replaceProperty(Platform, "OS", os);
    });

    it.each([true, false])("shows the current plan read-only with no Change plan row (portalAvailable=%s)", (portalAvailable) => {
      const openUrl = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
      mockUseSettingsBilling.mockReturnValue(settingsBillingState(portalAvailable));
      render(<BillingSettingsScreen />);

      expect(screen.getByText("Current plan")).toBeTruthy();
      expect(screen.getByText("Builder")).toBeTruthy();
      expect(screen.queryByLabelText("Change plan")).toBeNull();
      expect(screen.queryByText("Change plan")).toBeNull();
      expect(screen.queryByText(/browser|pricing|upgrade|buy|purchase/i)).toBeNull();
      expect(mockOpenPortal).not.toHaveBeenCalled();
      expect(openUrl).not.toHaveBeenCalledWith(PRICING_URL);
      expect(openUrl).not.toHaveBeenCalledWith(PORTAL_URL);
    });
  });

  describe("when the plan no longer stands (ENG-800)", () => {
    const paymentRequired = { runtimeProxyAllowed: false, reason: "payment_required" };
    const inGrace = { runtimeProxyAllowed: true, reason: "grace_period" };

    function maxPlan(status: string, access: object) {
      return {
        billing: {
          entitlement: { source: "stripe", planSlug: "matrix_max", status, portalAvailable: true, billingInterval: "monthly" },
          access,
        },
        isPending: false,
        isError: false,
        openPortal: mockOpenPortal,
        isOpeningPortal: false,
      };
    }

    describe.each(["ios", "android"] as const)("in the %s store build", (os) => {
      beforeEach(() => {
        jest.replaceProperty(Platform, "OS", os);
      });

      it.each([
        ["ended", "ended", paymentRequired],
        ["no", "ended", { runtimeProxyAllowed: false, reason: "no_entitlement" }],
        // A cancelled plan keeps its computer for a short grace period; the plan is still over.
        ["canceled", "cancelled", inGrace],
        ["canceled", "cancelled", paymentRequired],
        ["unpaid", "paused", paymentRequired],
        ["incomplete", "paused", paymentRequired],
        // Past the grace period, or a trial that ended without payment.
        ["past_due", "paused", paymentRequired],
        ["trialing", "paused", paymentRequired],
      ])("reads a %s plan as %s, with no billing interval, price or purchase", (status, label, access) => {
        const openUrl = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
        mockUseSettingsBilling.mockReturnValue(maxPlan(status === "no" ? "none" : status, access));
        render(<BillingSettingsScreen />);

        expect(screen.getByText(`Max · ${label}`)).toBeTruthy();
        expect(screen.queryByText(/monthly/)).toBeNull();
        expect(screen.queryByText(/[$€£]|\d|price|browser|pricing|upgrade|buy|purchase|subscribe|renew/i)).toBeNull();
        expect(screen.queryByLabelText("Change plan")).toBeNull();
        expect(openUrl).not.toHaveBeenCalled();
      });

      it("keeps a plan whose renewal failed as it is while the grace period lasts", () => {
        mockUseSettingsBilling.mockReturnValue(maxPlan("past_due", inGrace));
        render(<BillingSettingsScreen />);

        expect(screen.getByText("Max · monthly")).toBeTruthy();
      });
    });
  });

  describe("on the Free plan (ENG-520)", () => {
    function freeBillingState() {
      return {
        billing: { entitlement: { source: "free", planSlug: "matrix_free", status: "active", portalAvailable: false, billingInterval: null } },
        isPending: false,
        isError: false,
        openPortal: mockOpenPortal,
        isOpeningPortal: false,
      };
    }

    it.each(["ios", "android"] as const)("names the plan and the sleep rule, with no purchase copy, in the %s store build", (os) => {
      jest.replaceProperty(Platform, "OS", os);
      mockUseSettingsBilling.mockReturnValue(freeBillingState());
      render(<BillingSettingsScreen />);

      expect(screen.getByText("Free")).toBeTruthy();
      expect(screen.getByText(FREE_PLAN_COPY.sleep)).toBeTruthy();
      expect(screen.queryByText(/matrix_free/)).toBeNull();
      expect(screen.queryByText(/browser|pricing|upgrade|buy|purchase|paid/i)).toBeNull();
    });

    it("shows no upgrade action even in the web build, where paid owners get Change plan", () => {
      jest.replaceProperty(Platform, "OS", "web");
      mockUseSettingsBilling.mockReturnValue(freeBillingState());
      render(<BillingSettingsScreen />);

      expect(screen.getByText(FREE_PLAN_COPY.morePlans)).toBeTruthy();
      expect(screen.queryByLabelText("Change plan")).toBeNull();
      expect(screen.queryByText(/upgrade|change plan|always.on|pricing|paid plan/i)).toBeNull();
    });
  });

  describe("in the web build", () => {
    beforeEach(() => {
      jest.replaceProperty(Platform, "OS", "web");
    });

    it("opens billing management for an override-backed account with a linked customer", async () => {
      const openUrl = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
      render(<BillingSettingsScreen />);

      fireEvent.press(screen.getByLabelText("Change plan"));

      await waitFor(() => {
        expect(mockOpenPortal).toHaveBeenCalledTimes(1);
        expect(openUrl).toHaveBeenCalledWith(PORTAL_URL);
      });
      expect(openUrl).not.toHaveBeenCalledWith(PRICING_URL);
    });

    it("opens pricing when billing management is unavailable", async () => {
      const openUrl = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
      mockUseSettingsBilling.mockReturnValue(settingsBillingState(false));
      render(<BillingSettingsScreen />);

      fireEvent.press(screen.getByLabelText("Change plan"));

      await waitFor(() => {
        expect(openUrl).toHaveBeenCalledWith(PRICING_URL);
      });
      expect(mockOpenPortal).not.toHaveBeenCalled();
    });
  });
});
