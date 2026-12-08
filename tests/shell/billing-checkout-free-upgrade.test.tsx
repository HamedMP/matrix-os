// @vitest-environment jsdom

import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockBrowserTimeZone } from "../helpers/browser-timezone.js";

/**
 * ENG-520 launch guard: `POST /billing/checkout` answers a free plan owner
 * with 409 `free_upgrade_unavailable` until free to paid upgrade (ENG-606)
 * exists. BillingCheckoutPanel is the one checkout client for Web Desktop, Web
 * Canvas, Electron Desktop, Web Mobile, and the browser step of `matrix login`;
 * Native Mobile never starts checkout. Faults detected: the refusal shown as a
 * generic outage, or the server's error string rendered instead of the fixed copy.
 */

const posthogClientMock = vi.hoisted(() => ({ capturePostHogEvent: vi.fn(), capturePostHogLog: vi.fn(), getShellFeatureFlagSource: () => undefined }));
vi.mock("../../shell/src/lib/posthog-client.js", () => posthogClientMock);

async function loadBillingSection() {
  vi.resetModules();
  vi.doMock("@clerk/nextjs", () => ({
    useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_free", has: () => false }),
    useUser: () => ({ user: { publicMetadata: {} } }),
  }));
  const { resetMatrixBillingAccessCacheForTests } = await import("../../shell/src/hooks/useMatrixBillingAccess.js");
  resetMatrixBillingAccessCacheForTests();
  return await import("../../shell/src/components/settings/sections/BillingSection.js");
}

function mockCheckoutResponse(body: unknown) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    if (input === "/billing/checkout") {
      return new Response(JSON.stringify(body), { status: 409, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ access: { runtimeProxyAllowed: false } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
}

async function clickPay() {
  const { BillingSection } = await loadBillingSection();
  const onCheckoutNavigate = vi.fn();
  render(<BillingSection mode="provisioning" onCheckoutNavigate={onCheckoutNavigate} />);
  await waitFor(() => expect(screen.getByTestId("billing-configurator-layout")).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "Continue to pay" }));
  return onCheckoutNavigate;
}

describe("BillingCheckoutPanel free plan refusal", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockBrowserTimeZone("Europe/Berlin");
    window.history.replaceState({}, "", "/");
  });

  afterEach(() => vi.unstubAllEnvs());

  it("clears the unavailable Builder selection and prevents payment after a region change", async () => {
    vi.stubEnv("NEXT_PUBLIC_MATRIX_FLAGS", "all");
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) =>
      new Response(JSON.stringify(input === "/billing/offers" ? {
        free: { state: "open", region: "eu" },
        catalog: "studio-v2",
        observedAt: "2026-12-08T10:00:00Z",
        machines: [
          { planSlug: "matrix_builder", regionSlug: "region_fsn1", memoryGb: 32 },
          { planSlug: "matrix_starter", regionSlug: "region_ash", memoryGb: 8 },
        ],
      } : { access: { runtimeProxyAllowed: false } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const { BillingSection } = await loadBillingSection();
    const onCheckoutIntent = vi.fn(() => false);
    render(<BillingSection mode="provisioning" onCheckoutIntent={onCheckoutIntent} />);
    const builder = await screen.findByRole("button", { name: /Builder.*32 GB/ });
    fireEvent.click(builder);
    const pay = screen.getByRole<HTMLButtonElement>("button", { name: "Continue to pay" });
    expect(pay.disabled).toBe(false);

    fireEvent.click(screen.getByRole("radio", { name: /Ashburn/ }));
    const unavailableBuilder = screen.getByRole<HTMLButtonElement>("button", { name: /Builder.*Not offered/ });
    expect(unavailableBuilder.disabled).toBe(true);
    expect(pay.disabled).toBe(true);
    expect(unavailableBuilder.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(pay);
    expect(onCheckoutIntent).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.some(([input]) => input === "/billing/checkout")).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: /Starter/ }));
    fireEvent.click(pay);
    expect(onCheckoutIntent).toHaveBeenCalledWith(expect.objectContaining({
      planSlug: "matrix_starter", regionSlug: "region_ash",
    }));
  });

  it("shows the coming-soon message and does not navigate", async () => {
    mockCheckoutResponse({ code: "free_upgrade_unavailable", error: "Upgrades for free computers are coming soon." });
    const onCheckoutNavigate = await clickPay();
    expect(await screen.findByText("Upgrades for free computers are coming soon.")).toBeTruthy();
    expect(onCheckoutNavigate).not.toHaveBeenCalled();
  });

  it("shows the fixed client copy, never the server's error string", async () => {
    mockCheckoutResponse({ code: "free_upgrade_unavailable", error: "pg: relation user_machines /srv/secret" });
    await clickPay();
    expect(await screen.findByText("Upgrades for free computers are coming soon.")).toBeTruthy();
    expect(screen.queryByText(/user_machines/)).toBeNull();
  });

  it("offers a Builder buyer the waitlist email link when checkout is refused", async () => {
    mockCheckoutResponse({ error: "builder_waitlist" });
    const onCheckoutNavigate = await clickPay();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Builder is full right now");
    expect(within(alert).getByRole("link", { name: "Join the waitlist" }).getAttribute("href"))
      .toBe("mailto:support@matrix-os.com?subject=Builder%20waitlist");
    expect(onCheckoutNavigate).not.toHaveBeenCalled();
  });
});
