const mockUseSettingsBilling = jest.fn();
const mockOpenPortal = jest.fn();
const mockMobileAvailability = jest.fn();
const mockMobileHold = jest.fn();
const mockMobileCheckout = jest.fn();

jest.mock("@clerk/clerk-expo", () => ({
  useAuth: () => ({ userId: "user_billing", getToken: async () => "fixture-token" }),
}));

jest.mock("@/lib/requests/settings", () => ({
  requestMobileUpgrade: {
    availability: () => mockMobileAvailability(),
    hold: (...args: unknown[]) => mockMobileHold(...args),
    checkout: (...args: unknown[]) => mockMobileCheckout(...args),
  },
}));

jest.mock("@/lib/queries/use-settings-billing", () => ({
  useSettingsBilling: () => mockUseSettingsBilling(),
}));

import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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

function settingsBillingState(portalAvailable: boolean) {
  return {
    billing: {
      entitlement: { ...overrideEntitlement, portalAvailable },
    },
    isPending: false,
    isError: false,
    openPortal: mockOpenPortal,
    isOpeningPortal: false,
  };
}

function renderBilling() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  return render(<QueryClientProvider client={client}><BillingSettingsScreen /></QueryClientProvider>);
}

describe("billing settings", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockOpenPortal.mockResolvedValue(PORTAL_URL);
    mockMobileAvailability.mockResolvedValue(false);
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

    it("shows no upgrade action in the web build when the upgrade is disabled", () => {
      jest.replaceProperty(Platform, "OS", "web");
      mockUseSettingsBilling.mockReturnValue(freeBillingState());
      renderBilling();

      expect(screen.getByText(FREE_PLAN_COPY.morePlans)).toBeTruthy();
      expect(screen.queryByLabelText("Change plan")).toBeNull();
      expect(screen.queryByText(/upgrade|change plan|always.on|pricing|paid plan/i)).toBeNull();
    });

    it.each([
      ["Upgrade plan", "Builder"],
      ["Upgrade region", "Ashburn, Virginia"],
    ])("closes the %s picker while requesting a quote", async (picker, option) => {
      jest.replaceProperty(Platform, "OS", "web");
      mockUseSettingsBilling.mockReturnValue(freeBillingState());
      mockMobileAvailability.mockResolvedValue(true);
      const quote = {
        upgradeId: "pending", expiresAt: "2026-11-30T11:30:00.000Z",
        quote: { planSlug: "matrix_starter", regionSlug: "region_fsn1", vcpus: 2, memoryGb: 4, diskGb: 80, monthlyUsd: 25 },
      };
      let finishQuote!: (result: typeof quote) => void;
      mockMobileHold.mockReturnValueOnce(new Promise<typeof quote>((resolve) => { finishQuote = resolve; }));
      mockMobileCheckout.mockResolvedValueOnce("https://checkout.stripe.test/session");
      jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
      renderBilling();

      fireEvent.press(await screen.findByLabelText(`Open ${picker}`));
      expect(screen.getByLabelText(`Open ${option}`)).toBeTruthy();
      fireEvent.press(screen.getByLabelText("Open Review configuration"));
      expect(screen.queryByLabelText(`Open ${option}`)).toBeNull();
      expect(screen.queryByLabelText(`Open ${picker}`)).toBeNull();

      await act(async () => { finishQuote(quote); });
      fireEvent.press(screen.getByLabelText("Open Continue to Checkout"));
      await waitFor(() => expect(mockMobileCheckout).toHaveBeenCalledWith(expect.any(Function), quote));
    });

    it("requests a fresh quote for the same configuration after Checkout rejects an expired one", async () => {
      jest.replaceProperty(Platform, "OS", "web");
      mockUseSettingsBilling.mockReturnValue(freeBillingState());
      mockMobileAvailability.mockResolvedValue(true);
      const quote = {
        upgradeId: "original", expiresAt: "2026-11-30T11:30:00.000Z",
        quote: { planSlug: "matrix_starter", regionSlug: "region_fsn1", vcpus: 2, memoryGb: 4, diskGb: 80, monthlyUsd: 25 },
      };
      mockMobileHold.mockResolvedValueOnce(quote).mockResolvedValueOnce({ ...quote, upgradeId: "replacement" });
      mockMobileCheckout.mockRejectedValueOnce(new Error("Checkout expired"));
      renderBilling();

      fireEvent.press(await screen.findByText("Review configuration"));
      fireEvent.press(await screen.findByText("Continue to Checkout"));
      fireEvent.press(await screen.findByText("Review configuration"));
      await waitFor(() => expect(mockMobileHold).toHaveBeenCalledTimes(2));
      expect(mockMobileHold.mock.calls[0].slice(1)).toEqual(mockMobileHold.mock.calls[1].slice(1));
      expect(mockMobileCheckout).toHaveBeenCalledTimes(1);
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
