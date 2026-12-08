// @vitest-environment jsdom

import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { desktopPalette } from "@matrix-os/brand";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextDeveloperToolsSelection } from "../../shell/src/components/onboarding/developer-tools.js";
import { mockBrowserTimeZone } from "../helpers/browser-timezone.js";

const clerkState = vi.hoisted(() => ({
  isLoaded: true,
  isSignedIn: true,
  userId: "user_123" as string | null,
  activePlan: null as string | null,
  selectedPlan: null as string | null,
}));
const posthogClientMock = vi.hoisted(() => ({
  capturePostHogEvent: vi.fn(),
  capturePostHogLog: vi.fn(),
  // No PostHog in these tests: rollout gates fall back to the capability.
  getShellFeatureFlagSource: () => undefined,
}));

vi.mock("../../shell/src/lib/posthog-client.js", () => posthogClientMock);

function installClerkMock() {
  vi.doMock("@clerk/nextjs", () => ({
    useAuth: () => ({
      isLoaded: clerkState.isLoaded,
      isSignedIn: clerkState.isSignedIn,
      userId: clerkState.userId,
      has: ({ plan }: { plan: string }) => plan === clerkState.activePlan,
    }),
    useUser: () => ({ user: { publicMetadata: { selectedPlan: clerkState.selectedPlan } } }),
  }));
}

async function loadBillingSection() {
  vi.resetModules();
  installClerkMock();
  return await import("../../shell/src/components/settings/sections/BillingSection.js");
}

async function waitForBillingConfigurator() {
  await waitFor(() => expect(screen.getByTestId("billing-configurator-layout")).toBeTruthy());
}

function normalizedCssColor(color: string): string {
  const element = document.createElement("span");
  element.style.color = color;
  return element.style.color;
}

describe("BillingSection", () => {
  beforeEach(async () => {
    vi.resetModules();
    vi.restoreAllMocks();
    mockBrowserTimeZone("Europe/Berlin");
    window.localStorage.clear();
    window.history.replaceState({}, "", "/");
    installClerkMock();
    const { resetMatrixBillingAccessCacheForTests } = await import(
      "../../shell/src/hooks/useMatrixBillingAccess.js"
    );
    resetMatrixBillingAccessCacheForTests();
    clerkState.isLoaded = true;
    clerkState.isSignedIn = true;
    clerkState.userId = "user_123";
    clerkState.activePlan = null;
    clerkState.selectedPlan = null;
    posthogClientMock.capturePostHogEvent.mockReset();
    posthogClientMock.capturePostHogLog.mockReset();
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(JSON.stringify({ access: { runtimeProxyAllowed: false } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
  });

  it("keeps the selected CPX22 radio selected until None is chosen", () => {
    expect(nextDeveloperToolsSelection(["codex"], "codex", true)).toEqual(["codex"]);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("uses the Starter fourteen-day offer in deterministic screenshot mode", async () => {
    vi.stubEnv("NEXT_PUBLIC_E2E_TEST_BYPASS", "1");
    const { BillingSection } = await loadBillingSection();

    render(<BillingSection mode="provisioning" />);

    expect(screen.queryByText("Start your 14-day free trial")).toBeNull();
    expect(screen.getByRole("button", { name: "Start 14-day trial" })).toBeTruthy();
    vi.unstubAllEnvs();
  });

  it("uses a provider-neutral active fixture in deterministic screenshot mode", async () => {
    vi.stubEnv("NEXT_PUBLIC_E2E_TEST_BYPASS", "1");
    window.history.replaceState({}, "", "/?e2e_billing_state=active");
    const { BillingSection } = await loadBillingSection();

    render(<BillingSection />);

    expect(screen.getByRole("heading", { name: "Builder" })).toBeTruthy();
    expect(screen.getByText("$20/month")).toBeTruthy();
    expect(screen.getByText("Ashburn, Virginia")).toBeTruthy();
    expect(screen.queryByText(/\$100/)).toBeNull();
    expect(screen.queryByText(/cpx\d+/i)).toBeNull();
    const activeBadge = document.querySelector<HTMLElement>('[data-slot="badge"]');
    expect(activeBadge?.style.backgroundColor).toBe(normalizedCssColor(desktopPalette.surfaceMuted));
    expect(activeBadge?.style.borderColor).toBe(normalizedCssColor(desktopPalette.forestHover));
    expect(activeBadge?.style.color).toBe(normalizedCssColor(desktopPalette.forest));
    window.history.replaceState({}, "", "/");
    vi.unstubAllEnvs();
  });

  it("uses a recoverable open-checkout fixture in deterministic screenshot mode", async () => {
    vi.stubEnv("NEXT_PUBLIC_E2E_TEST_BYPASS", "1");
    window.history.replaceState({}, "", "/?e2e_billing_state=open-checkout");
    const { BillingSection } = await loadBillingSection();

    render(<BillingSection mode="provisioning" />);

    expect(screen.getByRole("button", { name: "Resume checkout" })).toBeTruthy();
    expect(screen.getByText(/Your Starter checkout is still open/)).toBeTruthy();
    expect((screen.getByRole("radio", { name: "Codex" }) as HTMLInputElement).checked).toBe(true);
    expect(
      screen.getByRole("radio", { name: "Claude Code" }).closest("fieldset[disabled]"),
    ).toBeTruthy();
    window.history.replaceState({}, "", "/");
    vi.unstubAllEnvs();
  });

  it("uses a recoverable unavailable fixture in deterministic screenshot mode", async () => {
    vi.stubEnv("NEXT_PUBLIC_E2E_TEST_BYPASS", "1");
    window.history.replaceState({}, "", "/?e2e_billing_state=unavailable");
    const { BillingSection } = await loadBillingSection();

    render(<BillingSection />);

    expect(screen.getByRole("alert").textContent).toContain("Billing status is unavailable");
    expect(screen.getByText("Unavailable")).toBeTruthy();
    expect(screen.queryByText("Checking billing status")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    await waitFor(() => expect(screen.getByRole("heading", { name: "Builder" })).toBeTruthy());
    expect(screen.getByText("$20/month")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    window.history.replaceState({}, "", "/");
    vi.unstubAllEnvs();
  });

  it("waits for Clerk before rendering a subscription state", async () => {
    clerkState.isLoaded = false;
    clerkState.activePlan = "matrix_starter";

    const { BillingSection } = await loadBillingSection();

    render(<BillingSection />);

    expect(screen.getByText("Checking")).toBeTruthy();
    expect(screen.getByText("Checking billing status")).toBeTruthy();
    expect(screen.queryByTestId("pricing-table")).toBeNull();
  });

  it("surfaces the subscription state and checkout action", async () => {
    clerkState.isLoaded = true;
    clerkState.activePlan = null;

    const { BillingSection } = await loadBillingSection();

    render(<BillingSection />);

    const billingHeading = screen.getByRole("heading", { name: "Billing" });
    expect(billingHeading).toBeTruthy();
    expect(billingHeading.parentElement?.parentElement?.className).toContain(
      "font-[family-name:var(--font-geist-sans)]",
    );
    await waitForBillingConfigurator();
    expect(screen.queryByText("Not active")).toBeNull();
    expect(screen.getByText("Choose your Matrix computer")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Continue to pay" })).toBeTruthy();
    expect(screen.getByText("Secure Stripe checkout")).toBeTruthy();
    expect(screen.queryByText("Visa")).toBeNull();
    expect(screen.queryByText("Mastercard")).toBeNull();
    expect(screen.queryByText("Monthly plan")).toBeNull();
    expect(screen.queryByRole("button", { name: "Annual" })).toBeNull();
    const developerTools = screen.getByRole("heading", { name: "Developer tools" });
    expect(developerTools).toBeTruthy();
    expect(developerTools.closest("section")?.querySelectorAll("img")).toHaveLength(4);
    expect(screen.queryByText("Power, agents, checkout. Your closest region is already selected.")).toBeNull();
    expect(screen.queryByText("Falkenstein, Germany")).toBeNull();
    expect(screen.queryByText("Dedicated VPS prepared before checkout")).toBeNull();
    expect(screen.queryByText("Your files and data persist across restarts")).toBeNull();
    expect(screen.queryByTestId("pricing-table")).toBeNull();
  });

  it("restores an open checkout and lets the owner resume or abandon it", async () => {
    let abandoned = false;
    const onCheckoutNavigate = vi.fn();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (input === "/billing/checkout" && init?.method === "POST") {
        return new Response(JSON.stringify({ url: "https://checkout.stripe.test/resume" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (input === "/billing/checkout/abandon" && init?.method === "POST") {
        abandoned = true;
        return new Response(JSON.stringify({ abandoned: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({
        access: { runtimeProxyAllowed: false, reason: "no_entitlement" },
        entitlement: null,
        trialOffer: { eligible: true, durationDays: 3,
          eligiblePlanSlugs: ["matrix_starter", "matrix_builder", "matrix_max"],
          durationDaysByPlan: { matrix_starter: 14, matrix_builder: 3, matrix_max: 3 } },
        activeCheckout: abandoned ? null : {
          status: "open",
          planSlug: "matrix_builder",
          interval: "monthly",
          regionSlug: "region_nbg1",
          developerTools: ["codex"],
        },
      }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const { BillingSection } = await loadBillingSection();

    render(<BillingSection mode="provisioning" onCheckoutNavigate={onCheckoutNavigate} />);

    await waitFor(() => expect(screen.getByRole("button", { name: "Resume checkout" })).toBeTruthy());
    expect(screen.getByText(/Your Builder checkout is still open/)).toBeTruthy();
    expect((screen.getByRole("checkbox", { name: "Codex" }) as HTMLInputElement).checked).toBe(true);
    expect(
      screen.getByRole("checkbox", { name: "Claude Code" }).closest("fieldset[disabled]"),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Resume checkout" }));
    await waitFor(() => expect(onCheckoutNavigate).toHaveBeenCalledWith("https://checkout.stripe.test/resume"));
    expect(fetchMock).toHaveBeenCalledWith("/billing/checkout", expect.objectContaining({
      body: JSON.stringify({
        planSlug: "matrix_builder",
        interval: "monthly",
        regionSlug: "region_nbg1",
        developerTools: ["codex"],
      }),
    }));

    fireEvent.click(screen.getByRole("button", { name: "Choose different options" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      "/billing/checkout/abandon",
      expect.objectContaining({ body: JSON.stringify({ runtimeSlot: "primary" }) }),
    ));
    await waitFor(() => expect(screen.getByRole("button", { name: "Start 14-day trial" })).toBeTruthy());
  });

  it("refreshes authoritative checkout state after an uncertain abandonment result", async () => {
    clerkState.isLoaded = true;
    clerkState.activePlan = null;
    let statusReads = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      if (input === "/billing/checkout/abandon") {
        throw new DOMException("The operation was aborted", "AbortError");
      }
      statusReads += 1;
      return new Response(JSON.stringify({
        access: { runtimeProxyAllowed: false, reason: "no_entitlement" },
        entitlement: null,
        trialOffer: { eligible: true, durationDays: 3 },
        activeCheckout: statusReads === 1 ? {
          status: "open",
          planSlug: "matrix_starter",
          interval: "monthly",
          regionSlug: "region_nbg1",
          developerTools: ["codex"],
        } : null,
      }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const { BillingSection } = await loadBillingSection();

    render(<BillingSection mode="provisioning" />);
    await screen.findByRole("button", { name: "Resume checkout" });
    fireEvent.click(screen.getByRole("button", { name: "Choose different options" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Start 3-day trial" })).toBeTruthy());
    expect(statusReads).toBeGreaterThanOrEqual(2);
  });

  it("keeps the release error visible when the authoritative checkout remains open", async () => {
    clerkState.isLoaded = true;
    clerkState.activePlan = null;
    let statusReads = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      if (input === "/billing/checkout/abandon") {
        throw new DOMException("The operation was aborted", "AbortError");
      }
      statusReads += 1;
      return new Response(JSON.stringify({
        access: { runtimeProxyAllowed: false, reason: "no_entitlement" },
        entitlement: null,
        trialOffer: { eligible: true, durationDays: 3 },
        activeCheckout: {
          status: "open",
          planSlug: "matrix_starter",
          interval: "monthly",
          regionSlug: "region_nbg1",
          developerTools: ["codex"],
        },
      }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const { BillingSection } = await loadBillingSection();

    render(<BillingSection mode="provisioning" />);
    await screen.findByRole("button", { name: "Resume checkout" });
    fireEvent.click(screen.getByRole("button", { name: "Choose different options" }));

    await waitFor(() => expect(statusReads).toBeGreaterThanOrEqual(2));
    expect(screen.getByRole("button", { name: "Resume checkout" })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain(
      "We couldn't release this checkout. Try again in a moment.",
    );
  });

  it.each([1, 7, 14])("shows a concise %i-day trial summary before opening Checkout", async (durationDays) => {
    const trialEnd = new Date(Date.now() + durationDays * 24 * 60 * 60 * 1000);
    const formattedTrialEnd = new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    }).format(trialEnd);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({
        access: { runtimeProxyAllowed: false },
        trialOffer: { eligible: true, durationDays },
      }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const { BillingSection } = await loadBillingSection();

    render(<BillingSection mode="provisioning" />);

    await waitFor(() => expect(screen.getByRole("button", { name: `Start ${durationDays}-day trial` })).toBeTruthy());
    expect(screen.queryByText(`Start your ${durationDays}-day free trial`)).toBeNull();
    expect(screen.queryByText("Card required")).toBeNull();
    expect(screen.getByText("$0 today").classList.contains("text-cream")).toBe(true);
    expect(screen.getByText(`Then $100/month on ${formattedTrialEnd}`)).toBeTruthy();
    expect(screen.queryByText(`Cancel before ${formattedTrialEnd}`)).toBeNull();
    expect(screen.getByRole("button", { name: `Start ${durationDays}-day trial` })).toBeTruthy();
  });

  it("removes the free offer when switching from an eligible Starter plan to Builder", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue(new Response(JSON.stringify({
      access: { runtimeProxyAllowed: false },
      trialOffer: { eligible: true, durationDays: 7, eligiblePlanSlugs: ["matrix_starter"] },
    }), { status: 200, headers: { "content-type": "application/json" } }));
    const { BillingSection } = await loadBillingSection();
    render(<BillingSection mode="provisioning" />);
    await waitForBillingConfigurator();
    expect(screen.getByRole("button", { name: /Starter/ }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Start 7-day trial" })).toBeTruthy();
    expect(screen.getByText("$0 today")).toBeTruthy();
    expect(screen.getByText(/permanently deleted.*7 days after.*trial ends/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Builder.*Recommended/ }));
    expect(screen.getByRole("button", { name: "Continue to pay" })).toBeTruthy();
    expect(screen.queryByText("$0 today")).toBeNull();
    expect(screen.queryByText(/Then .*month on/)).toBeNull();
    expect(screen.queryByText(/permanently deleted.*7 days after/)).toBeNull();
  });

  it("switches from fourteen Starter days to three Builder days, and never offers Max", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue(new Response(JSON.stringify({
      access: { runtimeProxyAllowed: false },
      trialOffer: { eligible: true, durationDays: 3,
        eligiblePlanSlugs: ["matrix_starter", "matrix_builder", "matrix_max"],
        durationDaysByPlan: { matrix_starter: 14, matrix_builder: 3, matrix_max: 3 } },
    }), { status: 200, headers: { "content-type": "application/json" } }));
    const { BillingSection } = await loadBillingSection();
    render(<BillingSection mode="provisioning" />);
    await screen.findByRole("button", { name: "Start 14-day trial" });
    fireEvent.click(screen.getByRole("button", { name: /Builder.*Recommended/ }));
    expect(screen.getByRole("button", { name: "Start 3-day trial" })).toBeTruthy();
    // Max is not sold (Hamed, 2026-12-08), even when an older offer lists it.
    expect(screen.queryByRole("button", { name: /^Max\b/ })).toBeNull();
    expect(screen.getByText("$0 today")).toBeTruthy();
  });

  it("selects the newly offered plan after loading without replacing a user choice", async () => {
    await loadBillingSection();
    const { BillingPanel } = await import("../../shell/src/components/settings/sections/BillingPanel.js");
    const offer = { eligible: true, durationDays: 3, eligiblePlanSlugs: ["matrix_starter"] as const,
      durationDaysByPlan: { matrix_starter: 14 } };
    const trialOffer = { ...offer, eligiblePlanSlugs: [...offer.eligiblePlanSlugs] };
    const view = render(<BillingPanel active={false} trialOffer={null} />);
    expect(screen.getByRole("button", { name: /Builder.*Recommended/ }).getAttribute("aria-pressed")).toBe("true");
    view.rerender(<BillingPanel active={false} trialOffer={trialOffer} />);
    expect(screen.getByRole("button", { name: "Start 14-day trial" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Builder.*Recommended/ }));
    view.rerender(<BillingPanel active={false} trialOffer={{ ...trialOffer }} />);
    expect(screen.getByRole("button", { name: /Builder.*Recommended/ }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Continue to pay" })).toBeTruthy();
  });

  it("honors an explicit account plan arriving after the initial offer", async () => {
    await loadBillingSection();
    const { BillingPanel } = await import("../../shell/src/components/settings/sections/BillingPanel.js");
    const trialOffer = { eligible: true, durationDays: 3,
      eligiblePlanSlugs: ["matrix_starter", "matrix_builder", "matrix_max"] as Array<"matrix_starter" | "matrix_builder" | "matrix_max">,
      durationDaysByPlan: { matrix_starter: 14, matrix_builder: 3, matrix_max: 3 } };
    const view = render(<BillingPanel active={false} trialOffer={trialOffer} />);
    expect(screen.getByRole("button", { name: "Start 14-day trial" })).toBeTruthy();
    clerkState.selectedPlan = "matrix_builder";
    view.rerender(<BillingPanel active={false} trialOffer={trialOffer} />);
    expect(screen.getByRole("button", { name: /Builder.*Recommended/ }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Start 3-day trial" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Starter\b/ }));
    view.rerender(<BillingPanel active={false} trialOffer={{ ...trialOffer }} />);
    // The account plan arriving again never replaces the owner's own choice.
    expect(screen.getByRole("button", { name: /^Starter\b/ }).getAttribute("aria-pressed")).toBe("true");
  });

  it("keeps the reserved three-day Builder offer instead of applying Starter policy", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue(new Response(JSON.stringify({
      access: { runtimeProxyAllowed: false },
      trialOffer: { eligible: true, durationDays: 3, eligiblePlanSlugs: ["matrix_builder"] },
    }), { status: 200, headers: { "content-type": "application/json" } }));
    const { BillingSection } = await loadBillingSection();
    render(<BillingSection mode="provisioning" />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Start 3-day trial" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /Starter/ }));
    expect(screen.queryByText("$0 today")).toBeNull();
    expect(screen.getByRole("button", { name: "Continue to pay" })).toBeTruthy();
  });

  it("fails closed when the server sends an invalid eligible-plan list", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue(new Response(JSON.stringify({
      access: { runtimeProxyAllowed: false },
      trialOffer: { eligible: true, durationDays: 7, eligiblePlanSlugs: ["not_a_plan"] },
    }), { status: 200, headers: { "content-type": "application/json" } }));
    const { BillingSection } = await loadBillingSection();
    render(<BillingSection mode="provisioning" />);
    await waitForBillingConfigurator();
    expect(screen.queryByText("$0 today")).toBeNull();
    expect(screen.getByRole("button", { name: "Continue to pay" })).toBeTruthy();
  });

  it("keeps immediate-payment language for additional computers", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({
        access: { runtimeProxyAllowed: false },
        trialOffer: { eligible: true, durationDays: 7 },
      }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const { BillingSection } = await loadBillingSection();

    render(<BillingSection mode="add-computer" checkoutRuntimeSlot="studio" />);

    const subscriptionBadge = await waitFor(() => screen.getByText("New subscription"));
    expect(subscriptionBadge.style.backgroundColor).toBe(normalizedCssColor(desktopPalette.canvas));
    expect(subscriptionBadge.style.borderColor).toBe(normalizedCssColor(desktopPalette.green));
    expect(subscriptionBadge.style.color).toBe(normalizedCssColor(desktopPalette.forest));
    expect(screen.getByRole("button", { name: "Continue to pay" })).toBeTruthy();
    expect(screen.queryByText("Start your 7-day free trial")).toBeNull();
  });

  it.each(["legacy", "Studio v2"] as const)("offers only authorized override plans and regions in the %s picker", async (picker) => {
    vi.stubEnv("NEXT_PUBLIC_MATRIX_FLAGS", picker === "Studio v2" ? "all" : "");
    const onCheckoutIntent = vi.fn(() => false);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({
        access: { runtimeProxyAllowed: true, reason: "active" },
        trialOffer: { eligible: false, durationDays: 3 },
        entitlement: {
          source: "override",
          planSlug: "internal",
          status: "active",
          maxRuntimeSlots: 3,
          includedRuntimeSlots: 3,
          addonRuntimeSlots: 0,
          allowedPlanSlugs: ["matrix_builder", "matrix_max"],
          allowedSelections: [
            { planSlug: "matrix_builder", regionSlug: "region_fsn1" },
            { planSlug: "matrix_builder", regionSlug: "region_nbg1" },
            { planSlug: "matrix_max", regionSlug: "region_nbg1" },
          ],
          portalAvailable: false,
          billingInterval: null,
          gracePeriodEndsAt: null,
          trialStartedAt: null,
          trialEndsAt: null,
          trialConvertedAt: null,
          firstTrialPaymentFailedAt: null,
          effectiveFrom: "2026-08-31T00:00:00.000Z",
          effectiveUntil: null,
          updatedAt: "2026-08-31T00:00:00.000Z",
        },
      }), { status: 200, headers: { "content-type": "application/json" } }),
    );
    const { BillingSection } = await loadBillingSection();

    render(<BillingSection mode="add-computer" checkoutRuntimeSlot="studio" onCheckoutIntent={onCheckoutIntent} />);
    await waitForBillingConfigurator();
    if (picker === "Studio v2") {
      fireEvent.click(screen.getByRole("button", { name: /Max/ }));
      expect(screen.queryByRole("button", { name: /Starter/ })).toBeNull();
      expect(screen.getByRole("radio", { name: /Nuremberg/, checked: true })).toBeTruthy();
      expect(screen.queryByRole("radio", { name: /Falkenstein/ })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Continue setup" }));
      expect(onCheckoutIntent).toHaveBeenCalledWith(expect.objectContaining({
        planSlug: "matrix_max", regionSlug: "region_nbg1",
      }));
      return;
    }
    fireEvent.click(screen.getByRole("button", { name: "Advanced settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Change server location" }));

    expect(screen.getByRole("button", { name: /Falkenstein, Germany/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Nuremberg, Germany/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Ashburn, Virginia/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Hillsboro, Oregon/ })).toBeNull();
  });

  it("does not replace a legacy trial price with the current catalog price", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({
        access: { runtimeProxyAllowed: true, reason: "active" },
        trialOffer: { eligible: false, durationDays: 7 },
        entitlement: {
          source: "stripe",
          planSlug: "matrix_builder",
          status: "trialing",
          maxRuntimeSlots: 1,
          includedRuntimeSlots: 1,
          addonRuntimeSlots: 0,
          allowedPlanSlugs: ["matrix_starter", "matrix_builder"],
          portalAvailable: true,
          billingInterval: "monthly",
          gracePeriodEndsAt: null,
          trialStartedAt: "2026-08-19T00:00:00.000Z",
          trialEndsAt: "2026-08-26T00:00:00.000Z",
          trialConvertedAt: null,
          firstTrialPaymentFailedAt: null,
          effectiveFrom: "2026-08-19T00:00:00.000Z",
          effectiveUntil: null,
          updatedAt: "2026-08-19T00:00:00.000Z",
        },
      }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const { BillingSection } = await loadBillingSection();

    render(<BillingSection />);

    await waitFor(() => expect(screen.getByText("Free trial active")).toBeTruthy());
    expect(screen.getByText("Your first monthly charge is on Aug 26, 2026.")).toBeTruthy();
    expect(screen.queryByText("Your first $100 monthly charge is on Aug 26, 2026.")).toBeNull();
    expect(screen.getByText("Cancel before Aug 26, 2026 to avoid being charged.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Manage trial" })).toBeTruthy();
  });

  it("routes a failed trial conversion to payment recovery instead of a new checkout", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({
        access: { runtimeProxyAllowed: false, reason: "payment_required" },
        trialOffer: { eligible: false, durationDays: 7 },
        entitlement: {
          source: "stripe", planSlug: "matrix_builder", status: "past_due",
          maxRuntimeSlots: 1, includedRuntimeSlots: 1, addonRuntimeSlots: 0,
          allowedPlanSlugs: ["matrix_starter", "matrix_builder"], portalAvailable: true,
          billingInterval: "monthly", gracePeriodEndsAt: null,
          trialStartedAt: "2026-08-19T00:00:00.000Z", trialEndsAt: "2026-08-26T00:00:00.000Z",
          trialConvertedAt: null, firstTrialPaymentFailedAt: "2026-08-26T00:00:00.000Z",
          effectiveFrom: "2026-08-19T00:00:00.000Z", effectiveUntil: null,
          updatedAt: "2026-08-26T00:00:00.000Z",
        },
      }), { status: 200, headers: { "content-type": "application/json" } }),
    );
    const { BillingSection } = await loadBillingSection();

    render(<BillingSection />);

    await waitFor(() => expect(screen.getByText("Payment required")).toBeTruthy());
    expect(screen.getByText("Runtime access is paused until the first payment succeeds.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Update payment method" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Continue to pay" })).toBeNull();
  });

  it("opts into plan-specific offers while preserving the requested runtime slot", async () => {
    await loadBillingSection();
    const { useMatrixBillingAccess } = await import("../../shell/src/hooks/useMatrixBillingAccess.js");
    function ScopedBillingProbe() {
      useMatrixBillingAccess("studio");
      return null;
    }
    render(<ScopedBillingProbe />);
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith(
      "/billing/status?runtimeSlot=studio&trialOfferVersion=2",
      expect.objectContaining({
        method: "GET",
        credentials: "include",
        headers: expect.objectContaining({ "x-matrix-billing-default-plan": "1" }),
      }),
    ));
  });

  it("shows a reconnecting billing session state when signed-out app-session billing returns 401", async () => {
    clerkState.isLoaded = true;
    clerkState.isSignedIn = false;
    clerkState.userId = null;
    clerkState.activePlan = null;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ access: { runtimeProxyAllowed: false } }), {
        status: 401,
        headers: { "content-type": "application/json", "x-auth-failure": "app-session-stale" },
      }),
    );

    const { BillingSection } = await loadBillingSection();

    render(<BillingSection />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      "/billing/status?trialOfferVersion=2",
      expect.objectContaining({
        credentials: "include",
        method: "GET",
      }),
    ));
    await waitFor(() => expect(screen.getByText("Reconnecting")).toBeTruthy());
    expect(screen.getByText("Reconnecting billing session")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Continue to pay" })).toBeNull();
  });

  it("does not cache signed-out billing 401 and unlocks after session refresh succeeds", async () => {
    clerkState.isLoaded = true;
    clerkState.isSignedIn = false;
    clerkState.userId = null;
    clerkState.activePlan = null;
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { "content-type": "application/json", "x-auth-failure": "app-session-stale" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access: { runtimeProxyAllowed: true, reason: "active" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );

    const { BillingSection } = await loadBillingSection();

    render(<BillingSection />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText("Reconnecting billing session")).toBeTruthy());

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2), { timeout: 5_000 });
    await waitFor(() => expect(screen.getAllByText("Active").length).toBeGreaterThanOrEqual(1));
  });

  it("shows payment setup instead of reconnecting for a plain signed-out billing 401", async () => {
    clerkState.isLoaded = true;
    clerkState.isSignedIn = false;
    clerkState.userId = null;
    clerkState.activePlan = null;
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
    );

    const { BillingSection } = await loadBillingSection();

    render(<BillingSection />);

    await waitForBillingConfigurator();
    expect(screen.queryByText("Reconnecting billing session")).toBeNull();
    expect(screen.getByRole("button", { name: "Continue to pay" })).toBeTruthy();
  });

  it("keeps billing status unknown and retries after transient status failures", async () => {
    clerkState.isLoaded = true;
    clerkState.activePlan = null;
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("{}", { status: 503 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access: { runtimeProxyAllowed: false } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );

    const { BillingSection } = await loadBillingSection();

    render(<BillingSection />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(screen.getByText("Checking billing status")).toBeTruthy();
    expect(screen.queryByText("Not active")).toBeNull();

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2), { timeout: 5000 });
    await waitForBillingConfigurator();
  });

  it("shows a recoverable error after repeated invalid billing responses", async () => {
    clerkState.isLoaded = true;
    clerkState.activePlan = null;
    const invalidResponse = () => new Response(JSON.stringify({
      access: { runtimeProxyAllowed: true, reason: "active" },
      entitlement: { effectiveFrom: "2026-09-07 12:34:56.123456+00" },
    }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(invalidResponse())
      .mockResolvedValueOnce(invalidResponse())
      .mockResolvedValueOnce(new Response(JSON.stringify({
        access: { runtimeProxyAllowed: false, reason: "no_entitlement" },
      }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }));

    const { BillingSection } = await loadBillingSection();

    render(<BillingSection />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2), { timeout: 5_000 });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain(
      "Billing status is unavailable",
    ));
    expect(screen.queryByText("Checking billing status")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    await waitForBillingConfigurator();
  });

  it("does not label an unavailable add-computer status as a new subscription", async () => {
    const invalidResponse = () => new Response(JSON.stringify({
      access: { runtimeProxyAllowed: true, reason: "active" },
      entitlement: { effectiveFrom: "2026-09-07 12:34:56.123456+00" },
    }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(invalidResponse())
      .mockResolvedValueOnce(invalidResponse());

    const { BillingSection } = await loadBillingSection();

    render(<BillingSection mode="add-computer" />);

    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain(
      "Billing status is unavailable",
    ), { timeout: 5_000 });
    expect(screen.getByText("Unavailable")).toBeTruthy();
    expect(screen.queryByText("New subscription")).toBeNull();
  });

  it("sends the selected Matrix plan, region, agents, and campaign attribution to monthly checkout", async () => {
    window.history.replaceState({}, "", "/?rdt_cid=reddit-click&utm_source=reddit&utm_medium=cpc&utm_campaign=launch");
    clerkState.isLoaded = true;
    clerkState.activePlan = null;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ url: "https://checkout.stripe.test/session" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const { BillingSection } = await loadBillingSection();

    render(<BillingSection />);
    await waitForBillingConfigurator();

    fireEvent.click(screen.getByRole("button", { name: /Builder/ }));
    expect(screen.queryByRole("button", { name: "Change server location" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Advanced settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Change server location" }));
    fireEvent.click(screen.getByRole("button", { name: /Ashburn, Virginia/ }));
    fireEvent.click(screen.getByRole("button", { name: "Continue to pay" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/billing/checkout",
        expect.objectContaining({
          body: JSON.stringify({
            planSlug: "matrix_builder",
            interval: "monthly",
            regionSlug: "region_ash",
            developerTools: ["codex", "claude-code", "opencode", "pi"],
            attribution: {
              rdt_cid: "reddit-click",
              utm_source: "reddit",
              utm_medium: "cpc",
              utm_campaign: "launch",
              landing_path: "/?rdt_cid=reddit-click&utm_source=reddit&utm_medium=cpc&utm_campaign=launch",
            },
          }),
        }),
      ),
    );
    window.history.replaceState({}, "", "/");
  });

  it("offers Finland in onboarding and submits Helsinki for checkout", async () => {
    clerkState.isLoaded = true;
    clerkState.activePlan = null;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ url: "https://checkout.stripe.test/session" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const { BillingSection } = await loadBillingSection();

    render(<BillingSection mode="provisioning" />);
    await waitForBillingConfigurator();
    fireEvent.click(screen.getByRole("button", { name: "Advanced settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Change server location" }));
    expect(screen.getByText("Finland")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Helsinki, Finland/ }));
    expect(screen.getByRole("button", { name: "Change server location" }).textContent).toContain("Helsinki, Finland");
    fireEvent.click(screen.getByRole("button", { name: "Continue to pay" }));

    await waitFor(() => {
      const checkoutCall = fetchMock.mock.calls.find(([url]) => url === "/billing/checkout");
      expect(checkoutCall).toBeDefined();
      expect(JSON.parse((checkoutCall![1] as RequestInit).body as string).regionSlug).toBe("region_hel1");
    });
  });

  it("opens secure checkout while computer preparation continues in the background", async () => {
    clerkState.isLoaded = true;
    clerkState.activePlan = null;
    let resolveCheckout!: (response: Response) => void;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      if (input === "/billing/checkout") {
        return await new Promise<Response>((resolve) => { resolveCheckout = resolve; });
      }
      return new Response(JSON.stringify({ access: { runtimeProxyAllowed: false } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const { BillingSection } = await loadBillingSection();

    const onCheckoutNavigate = vi.fn();
    render(<BillingSection mode="provisioning" onCheckoutNavigate={onCheckoutNavigate} />);
    await waitForBillingConfigurator();
    fireEvent.click(screen.getByRole("button", { name: "Continue to pay" }));

    expect(await screen.findByRole("button", { name: "Opening secure checkout" })).toBeTruthy();
    await act(async () => {
      resolveCheckout(new Response(JSON.stringify({ url: "https://checkout.stripe.test/session" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }));
    });
    expect(onCheckoutNavigate).toHaveBeenCalledWith("https://checkout.stripe.test/session");
  });

  it("closes only the picker on Escape without dismissing the Settings panel", async () => {
    clerkState.isLoaded = true;
    clerkState.activePlan = null;

    const { BillingSection } = await loadBillingSection();

    render(<BillingSection />);
    await waitForBillingConfigurator();

    fireEvent.click(screen.getByRole("button", { name: "Advanced settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Change server location" }));
    expect(screen.getByText("Choose a server location")).toBeTruthy();

    // The Settings panel registers a window-level Escape handler; it must not
    // receive the event once the picker has handled and stopped it.
    const settingsEscape = vi.fn();
    window.addEventListener("keydown", settingsEscape);
    try {
      fireEvent.keyDown(document, { key: "Escape" });
    } finally {
      window.removeEventListener("keydown", settingsEscape);
    }

    expect(screen.queryByText("Choose a server location")).toBeNull();
    expect(settingsEscape).not.toHaveBeenCalled();
  });

  it("includes a safe return path when checkout is launched from CLI device setup", async () => {
    clerkState.isLoaded = true;
    clerkState.activePlan = null;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ url: "https://checkout.stripe.test/session" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const { BillingSection } = await loadBillingSection();

    render(
      <BillingSection
        mode="provisioning"
        checkoutReturnPath="/?device_return=%2Fauth%2Fdevice%3Fuser_code%3DBCDF-GHJK"
      />,
    );
    await waitForBillingConfigurator();
    fireEvent.click(screen.getByRole("button", { name: "Continue to pay" }));

    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([input]) => input === "/billing/checkout")).toBe(true),
    );
    const checkoutCall = fetchMock.mock.calls.find(([input]) => input === "/billing/checkout");
    const checkoutBody = JSON.parse(String(checkoutCall?.[1]?.body));
    expect(checkoutBody).toMatchObject({
      planSlug: "matrix_builder",
      interval: "monthly",
      developerTools: ["codex", "claude-code", "opencode", "pi"],
      returnPath: "/?device_return=%2Fauth%2Fdevice%3Fuser_code%3DBCDF-GHJK",
    });
    expect(checkoutBody).not.toHaveProperty("attribution");
  });

  it("explains how to resume a checkout with different selections", async () => {
    clerkState.isLoaded = true;
    clerkState.activePlan = null;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      if (input === "/billing/checkout") {
        return new Response(JSON.stringify({
          error: "Checkout selection conflicts with an open session",
          code: "checkout_selection_conflict",
          selection: {
            planSlug: "matrix_starter",
            interval: "annual",
            regionSlug: "region_nbg1",
          },
        }), {
          status: 409,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ access: { runtimeProxyAllowed: false } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const { BillingSection } = await loadBillingSection();

    render(<BillingSection mode="provisioning" />);
    await waitForBillingConfigurator();
    fireEvent.click(screen.getByRole("button", { name: "Continue to pay" }));

    expect(
      await screen.findByText(
        "A Starter annual checkout in Nuremberg, Germany is already open. Select those choices to continue it.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Checkout is unavailable. Try again in a moment.")).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(
      "/billing/checkout",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("uses provisioning copy when billing is shown before the hosted computer exists", async () => {
    clerkState.isLoaded = true;
    clerkState.activePlan = null;

    const { BillingSection } = await loadBillingSection();

    render(<BillingSection mode="provisioning" />);

    expect(screen.getByRole("heading", { name: "Billing" })).toBeTruthy();
    await waitForBillingConfigurator();
    expect(screen.getByText("Choose your Matrix computer")).toBeTruthy();
    expect(screen.queryByText("Computer power")).toBeNull();
    expect(screen.queryByRole("button", { name: "Change computer" })).toBeNull();

    // Starter and Builder, then the 64 GB contact tile, in one horizontal row (no Max plan, Hamed 2026-12-08).
    const starter = screen.getByRole("button", { name: /^Starter\b/i });
    const builder = screen.getByRole("button", { name: /^Builder\b/i });
    const contact = screen.getByRole("link", { name: /Need 64 GB\?/ });
    expect(starter).toBeTruthy();
    expect(screen.getByText("$20")).toBeTruthy();
    expect(builder).toBeTruthy();
    expect(screen.getAllByText("$100").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByRole("button", { name: /^Max\b/i })).toBeNull();
    expect(screen.queryByText("$200")).toBeNull();
    expect(contact.getAttribute("href")).toMatch(/^mailto:support@matrix-os\.com/);
    expect(starter.parentElement).toBe(builder.parentElement);
    expect(builder.parentElement).toBe(contact.parentElement);
    expect(starter.parentElement?.className).toContain("grid-cols-3");
    expect(builder.className).toContain("border-[#0E3422]");
    expect(builder.className).toContain("bg-[#F4F7ED]");
    expect(builder.className).not.toContain("ember");
    expect(screen.getByText("For everyday use")).toBeTruthy();
    expect(screen.getByText("For technical work and building")).toBeTruthy();
    expect(screen.queryByText("For serious, demanding workloads")).toBeNull();
    expect(screen.queryByText(/CPX22|CPX42|CPX52/)).toBeNull();

    const planLabels = screen.getAllByText("Builder");
    expect(planLabels).toHaveLength(2);
    for (const label of planLabels) {
      expect(label.className).toContain("font-[family-name:var(--font-bricolage)]");
    }

    const codingAgents = screen.getByRole("list", { name: "Coding agents" });
    expect(codingAgents.className).toContain("grid-cols-2");
    const selectedAgent = screen.getByRole("checkbox", { name: "Codex" }).closest("label");
    expect(selectedAgent?.className).toContain("border-[#0E3422]");
    expect(selectedAgent?.className).toContain("bg-[#F4F7ED]");
    expect(selectedAgent?.className).not.toContain("ember");

    // Region options stay out of sight until Advanced settings is expanded.
    expect(screen.queryByRole("button", { name: "Change server location" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Advanced settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Change server location" }));
    expect(screen.getAllByText("Region").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Closest available location is selected")).toBeTruthy();
    expect(screen.getAllByText("🇩🇪").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("Falkenstein, Germany").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Nuremberg, Germany")).toBeTruthy();
    expect(screen.getAllByText("🇺🇸").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("Ashburn, Virginia")).toBeTruthy();
    expect(screen.getByText("Hillsboro, Oregon")).toBeTruthy();
    expect(screen.getByText("ash")).toBeTruthy();
    expect(screen.getByText("hil")).toBeTruthy();
    expect(screen.queryByText("sin")).toBeNull();
    expect(screen.getByRole("heading", { name: "Developer tools" })).toBeTruthy();
    expect((screen.getByRole("checkbox", { name: "Codex" }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole("button", { name: "Continue to pay" })).toBeTruthy();
    expect(screen.queryByTestId("pricing-table")).toBeNull();
  });

  it("uses a single-choice developer tool selector for CPX22", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      if (input === "/billing/checkout") {
        return new Response(JSON.stringify({ url: "https://checkout.stripe.test/session" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ access: { runtimeProxyAllowed: false } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const { BillingSection } = await loadBillingSection();

    render(<BillingSection mode="provisioning" />);
    await waitForBillingConfigurator();
    fireEvent.click(screen.getByRole("button", { name: /^Starter\b/i }));

    expect(screen.getByText(
      "Preinstall one coding agent, or choose None.",
    )).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Codex" })).toBeNull();
    expect((screen.getByRole("radio", { name: "Codex" }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("radio", { name: "None" }) as HTMLInputElement).checked).toBe(false);

    fireEvent.click(screen.getByRole("radio", { name: "Claude Code" }));
    expect((screen.getByRole("radio", { name: "Codex" }) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByRole("radio", { name: "Claude Code" }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Continue to pay" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      "/billing/checkout",
      expect.objectContaining({
        body: JSON.stringify({
          planSlug: "matrix_starter",
          interval: "monthly",
          regionSlug: "region_fsn1",
          developerTools: ["claude-code"],
        }),
      }),
    ));
  });

  it("allows no developer tool on CPX22 and restores multi-select on larger computers", async () => {
    const { BillingSection } = await loadBillingSection();

    render(<BillingSection mode="provisioning" />);
    await waitForBillingConfigurator();
    fireEvent.click(screen.getByRole("button", { name: /^Starter\b/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Builder\b/i }));
    for (const agent of ["Codex", "Claude Code", "OpenCode", "Pi"]) {
      expect((screen.getByRole("checkbox", { name: agent }) as HTMLInputElement).checked).toBe(true);
    }

    fireEvent.click(screen.getByRole("button", { name: /^Starter\b/i }));
    fireEvent.click(screen.getByRole("radio", { name: "None" }));
    expect((screen.getByRole("radio", { name: "None" }) as HTMLInputElement).checked).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: /^Builder\b/i }));
    expect(screen.queryByRole("radio", { name: "None" })).toBeNull();
    expect(screen.getByRole("checkbox", { name: "Codex" })).toBeTruthy();
    expect(screen.getByText("Choose command-line agents to preinstall on this VPS.")).toBeTruthy();
  });

  it("keeps Asia Starter on the US machine's multi-agent policy", async () => {
    mockBrowserTimeZone("Asia/Shanghai");
    const { BillingSection } = await loadBillingSection();

    render(<BillingSection mode="provisioning" />);
    await waitForBillingConfigurator();
    fireEvent.click(screen.getByRole("button", { name: /^Starter\b/i }));
    expect(screen.queryByRole("radio", { name: "None" })).toBeNull();
    for (const agent of ["Codex", "Claude Code", "OpenCode", "Pi"]) {
      expect(screen.getByRole("checkbox", { name: agent })).toBeTruthy();
    }
    fireEvent.click(screen.getByRole("button", { name: "Advanced settings" }));
    expect(screen.getByRole("button", { name: "Change server location" }).textContent).toContain(
      "Hillsboro, Oregon",
    );
  });

  it("keeps an explicit EU location over the Asia suggestion and uses CPX22 controls", async () => {
    mockBrowserTimeZone("Asia/Shanghai");
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(
      JSON.stringify({ url: "https://checkout.stripe.test/session" }),
      { status: 200, headers: { "content-type": "application/json" } },
    ));
    const { BillingSection } = await loadBillingSection();

    render(<BillingSection mode="provisioning" />);
    await waitForBillingConfigurator();
    fireEvent.click(screen.getByRole("button", { name: "Advanced settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Change server location" }));
    fireEvent.click(screen.getByRole("button", { name: /Falkenstein, Germany/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Starter\b/i }));
    fireEvent.click(screen.getByRole("radio", { name: "None" }));
    expect(screen.queryByRole("checkbox", { name: "Codex" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Continue to pay" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      "/billing/checkout",
      expect.objectContaining({ body: JSON.stringify({
        planSlug: "matrix_starter", interval: "monthly", regionSlug: "region_fsn1", developerTools: [],
      }) }),
    ));
  });

  it("prefills the closest server for an American browser timezone", async () => {
    mockBrowserTimeZone("America/New_York");
    const { BillingSection } = await loadBillingSection();

    render(<BillingSection mode="provisioning" />);

    await waitForBillingConfigurator();
    expect(screen.queryByRole("button", { name: "Change server location" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Advanced settings" }));
    expect(screen.getByRole("button", { name: "Change server location" }).textContent).toContain(
      "Ashburn, Virginia",
    );
  });

  it("keeps server location collapsed below computer power and agent provisioning", async () => {
    const { BillingSection } = await loadBillingSection();
    render(<BillingSection mode="provisioning" />);

    await waitForBillingConfigurator();
    const computer = screen.getByRole("group", { name: "Choose your Matrix computer" });
    const agents = screen.getByRole("heading", { name: "Developer tools" });
    const advanced = screen.getByRole("button", { name: "Advanced settings" });
    const follows = Node.DOCUMENT_POSITION_FOLLOWING;

    expect(computer.compareDocumentPosition(agents) & follows).toBeTruthy();
    expect(agents.compareDocumentPosition(advanced) & follows).toBeTruthy();
    expect(advanced.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: "Change server location" })).toBeNull();

    fireEvent.click(advanced);
    const location = screen.getByRole("button", { name: "Change server location" });
    expect(advanced.getAttribute("aria-expanded")).toBe("true");
    expect(advanced.compareDocumentPosition(location) & follows).toBeTruthy();
    expect(location.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: /Ashburn, Virginia/ })).toBeNull();
  });

  it("aligns the provisioning intro and checkout summary in the same layout row", async () => {
    clerkState.isLoaded = true;
    clerkState.activePlan = null;

    const { BillingSection } = await loadBillingSection();

    render(<BillingSection mode="provisioning" />);

    await waitForBillingConfigurator();
    const layout = screen.getByTestId("billing-configurator-layout");
    const mainColumn = screen.getByTestId("billing-configurator-main");
    const heading = screen.getByRole("heading", {
      name: "Choose your Matrix computer",
    });
    const summary = screen.getByRole("complementary");

    expect(layout.children).toHaveLength(2);
    expect(layout.children[0]).toBe(mainColumn);
    expect(layout.children[1]).toBe(summary);
    expect(layout.className).toContain("lg:grid-cols-[minmax(0,1fr)_340px]");
    expect(layout.className).toContain("lg:items-start");
    expect(mainColumn.contains(heading)).toBe(true);
  });

  it("uses device setup copy when billing is opened from CLI login", async () => {
    clerkState.isLoaded = true;
    clerkState.activePlan = null;

    const { BillingSection } = await loadBillingSection();

    render(
      <BillingSection
        mode="device-setup"
        checkoutReturnPath="/?device_return=%2Fauth%2Fdevice%3Fuser_code%3DBCDF-GHJK"
      />,
    );

    expect(screen.getByRole("heading", { name: "Billing" })).toBeTruthy();
    await waitForBillingConfigurator();
    expect(screen.queryByText(/returns to CLI device approval/)).toBeNull();
    expect(screen.getByText("Finish billing")).toBeTruthy();
    expect(screen.queryByText("Billing settings")).toBeNull();
    expect(screen.queryByText(/Review your plan and region here/)).toBeNull();
    expect(screen.getByRole("button", { name: "Continue to pay" })).toBeTruthy();
  });

  it.each(["matrix_starter", "matrix_builder", "matrix_max"])(
    "marks billing as active when Clerk grants the %s plan",
    async (plan) => {
    clerkState.isLoaded = true;
    clerkState.activePlan = plan;

    const { BillingSection } = await loadBillingSection();

    render(<BillingSection />);

    expect(screen.getAllByText("Active").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Current plan")).toBeTruthy();
    expect(screen.getAllByText("Legacy plan").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByTestId("pricing-table")).toBeNull();
    },
  );

  it("shows current Stripe plan details and portal actions when billing is active", async () => {
    clerkState.isLoaded = true;
    clerkState.activePlan = null;
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({
          access: { runtimeProxyAllowed: true, reason: "active" },
          entitlement: {
            source: "stripe",
            planSlug: "matrix_builder",
            status: "active",
            maxRuntimeSlots: 3,
            includedRuntimeSlots: 2,
            addonRuntimeSlots: 1,
            allowedPlanSlugs: ["matrix_starter", "matrix_builder"],
            portalAvailable: true,
            billingInterval: "monthly",
            recurringPrice: {
              unitAmountMinor: 2000,
              currency: "usd",
              interval: "monthly",
              intervalCount: 1,
              quantity: 1,
            },
            runtimePlacement: {
              regionSlug: "region_ash",
              label: "Ashburn, Virginia",
              countryLabel: "United States",
              networkZone: "us-east",
            },
            gracePeriodEndsAt: "2026-06-02T00:00:00.000Z",
            trialStartedAt: null,
            trialEndsAt: null,
            trialConvertedAt: null,
            firstTrialPaymentFailedAt: null,
            effectiveFrom: "2026-05-30T00:00:00.000Z",
            effectiveUntil: null,
            updatedAt: "2026-05-30T00:00:00.000Z",
          },
        }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValue(
        new Response(JSON.stringify({ url: "https://billing.stripe.test/session" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );

    const { BillingSection } = await loadBillingSection();

    render(<BillingSection />);

    await waitFor(() => expect(screen.getAllByText("Builder").length).toBeGreaterThanOrEqual(1));
    expect(screen.getByText("Current plan")).toBeTruthy();
    expect(screen.getByText("3")).toBeTruthy();
    expect(screen.getByText("2 included, 1 add-on")).toBeTruthy();
    expect(screen.getByText("$20/month")).toBeTruthy();
    expect(screen.getByText("Ashburn, Virginia")).toBeTruthy();
    expect(screen.queryByText("Machine")).toBeNull();
    expect(screen.queryByText(/cpx\d+/i)).toBeNull();
    expect(screen.queryByText(/hetzner/i)).toBeNull();
    await waitFor(() => expect(posthogClientMock.capturePostHogEvent).toHaveBeenCalledWith(
      "shell_billing",
      expect.objectContaining({
        event: "view_active_billing",
        plan_slug: "matrix_builder",
        recurring_unit_amount_minor: 2000,
        recurring_total_amount_minor: 2000,
        currency: "usd",
        region_slug: "region_ash",
        location_label: "Ashburn, Virginia",
      }),
    ));
    const activeView = posthogClientMock.capturePostHogEvent.mock.calls.find(
      ([event, properties]) => event === "shell_billing"
        && (properties as { event?: string }).event === "view_active_billing",
    )?.[1];
    expect(activeView).not.toHaveProperty("selected_price_usd");
    expect(screen.getByText("Receipts and payment")).toBeTruthy();
    expect(screen.getByText("Canceling")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "View receipts" }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/billing/portal",
        expect.objectContaining({ method: "POST" }),
      ),
    );
  });

  it("does not label the monthly catalog price as an annual charge", async () => {
    clerkState.isLoaded = true;
    clerkState.activePlan = null;
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({
        access: { runtimeProxyAllowed: true, reason: "active" },
        entitlement: {
          source: "stripe",
          planSlug: "matrix_builder",
          status: "active",
          maxRuntimeSlots: 1,
          includedRuntimeSlots: 1,
          addonRuntimeSlots: 0,
          allowedPlanSlugs: ["matrix_starter", "matrix_builder"],
          portalAvailable: true,
          billingInterval: "annual",
          gracePeriodEndsAt: null,
          trialStartedAt: null,
          trialEndsAt: null,
          trialConvertedAt: null,
          firstTrialPaymentFailedAt: null,
          effectiveFrom: "2026-05-30T00:00:00.000Z",
          effectiveUntil: null,
          updatedAt: "2026-05-30T00:00:00.000Z",
        },
      }), { status: 200, headers: { "content-type": "application/json" } }),
    );
    const { BillingSection } = await loadBillingSection();

    render(<BillingSection />);

    await waitFor(() => expect(screen.getByText("Annual")).toBeTruthy());
    expect(screen.queryByText("$100")).toBeNull();
    expect(screen.queryByText("per year")).toBeNull();
  });

  it("does not mark billing active for the legacy Clerk early_adopter plan", async () => {
    clerkState.isLoaded = true;
    clerkState.activePlan = "early_adopter";

    const { BillingSection } = await loadBillingSection();

    render(<BillingSection />);

    await waitForBillingConfigurator();
    expect(screen.queryByText("Not active")).toBeNull();
  });
});
