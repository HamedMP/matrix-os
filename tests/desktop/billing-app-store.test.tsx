// @vitest-environment jsdom

import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BillingSection from "../../desktop/src/renderer/src/features/settings/sections/BillingSection";
import { useConnection } from "../../desktop/src/renderer/src/stores/connection";
import { answerBillingStatus, appStoreBillingStatus, type AppStorePlanFixture } from "../fixtures/app-store-billing.js";
import { mockBrowserTimeZone } from "../helpers/browser-timezone.js";

const APPLE_SUBSCRIPTIONS = "https://apps.apple.com/account/subscriptions";
const STRIPE_CONTROLS = /manage billing|checkout|trial|billing setup/i;

function renderBilling(state: AppStorePlanFixture) {
  const api = { get: vi.fn(async (path: string) => answerBillingStatus(path, appStoreBillingStatus(state))), post: vi.fn() };
  useConnection.setState({ status: "signed-in", platformHost: "https://app.matrix-os.com", api: api as never });
  return { api, ...render(<BillingSection />) };
}

describe("Electron Billing for an App Store plan", () => {
  beforeEach(() => {
    mockBrowserTimeZone("Europe/Berlin");
    window.operator = { invoke: vi.fn(async () => ({ ok: true })), on: vi.fn(() => () => undefined) };
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("asks for the billing source and opens Apple's page instead of the Stripe portal", async () => {
    const { api } = renderBilling("live");

    expect(await screen.findByText("Billed by the App Store, manage it on your iPhone or iPad.")).toBeTruthy();
    expect(api.get).toHaveBeenCalledWith("/billing/status?trialOfferVersion=2&entitlementSourceVersion=2");
    expect(screen.getByText("Renews")).toBeTruthy();
    expect(screen.getByText("Jan 15, 2027")).toBeTruthy();
    expect(screen.queryByRole("button", { name: STRIPE_CONTROLS })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Manage subscription" }));
    expect(window.operator.invoke).toHaveBeenCalledWith("shell:open-external", { url: APPLE_SUBSCRIPTIONS });
    expect(api.post).not.toHaveBeenCalled();
  });

  it.each([
    ["renewal-off", "Your Starter plan ends on Jan 15, 2027", "Manage subscription"],
    ["grace", "Apple couldn’t renew your plan", "Update payment method"],
    ["paused", "Your App Store payment didn’t go through", "Update payment method"],
  ] as const)("explains a %s plan and offers no Stripe checkout", async (state, title, action) => {
    renderBilling(state);

    expect(await screen.findByText(title)).toBeTruthy();
    expect(screen.getByRole("button", { name: action })).toBeTruthy();
    expect(screen.queryByRole("button", { name: STRIPE_CONTROLS })).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("says an ended plan ended and lets the owner choose a plan", async () => {
    renderBilling("ended");

    expect(await screen.findByText("Your Starter plan has ended")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Continue to checkout" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Manage billing" })).toBeNull();
    expect(screen.queryByText("Billed by the App Store, manage it on your iPhone or iPad.")).toBeNull();
  });
});
