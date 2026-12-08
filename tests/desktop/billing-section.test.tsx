// @vitest-environment jsdom

import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BillingSection from "../../desktop/src/renderer/src/features/settings/sections/BillingSection";
import SettingsView from "../../desktop/src/renderer/src/features/settings/SettingsView";
import { useConnection } from "../../desktop/src/renderer/src/stores/connection";
import { AppError } from "../../desktop/src/shared/app-error";
import { mockBrowserTimeZone } from "../helpers/browser-timezone.js";

const activeBilling = {
  access: { runtimeProxyAllowed: true, reason: "active" },
  trialOffer: { eligible: false, durationDays: 3 },
  entitlement: {
    source: "stripe",
    planSlug: "matrix_builder",
    status: "active",
    maxRuntimeSlots: 2,
    includedRuntimeSlots: 1,
    addonRuntimeSlots: 1,
    allowedPlanSlugs: ["matrix_starter", "matrix_builder"],
    portalAvailable: true,
    billingInterval: "monthly",
    gracePeriodEndsAt: null,
    trialStartedAt: null,
    trialEndsAt: null,
    trialConvertedAt: null,
    firstTrialPaymentFailedAt: null,
    effectiveFrom: "2026-06-01T00:00:00.000Z",
    effectiveUntil: null,
    updatedAt: "2026-06-01T00:00:00.000Z",
  },
};

function makeApi(statusResponse: unknown) {
  return {
    baseUrl: "https://app.matrix-os.com",
    forRuntime(_runtimeSlot: string) { return this; },
    get: vi.fn(async (_path?: string) => statusResponse),
    getText: vi.fn(),
    post: vi.fn(async (path: string) => ({
      url: path === "/billing/portal" ? "https://billing.stripe.test/session" : "https://checkout.stripe.test/session",
    })),
    patch: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
    putText: vi.fn(),
  };
}

describe("desktop billing settings", () => {
  beforeEach(() => {
    mockBrowserTimeZone("Europe/Berlin");
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn().mockReturnValue({ matches: false }),
    });
    window.operator = {
      invoke: vi.fn(async (channel: string) => {
        if (channel === "state:get") return { value: { theme: "light" } };
        return { ok: true };
      }),
      on: vi.fn(() => () => undefined),
    };
    useConnection.setState({
      status: "signed-in",
      handle: "operator",
      displayName: "Ada Operator",
      imageUrl: null,
      platformHost: "https://app.matrix-os.com",
      runtimeSlot: "primary",
      api: makeApi(activeBilling) as never,
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("opens billing from the agent-first settings navigation", async () => {
    render(<SettingsView />);
    expect(screen.getByRole("heading", { name: "Agents & providers" })).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Billing" }));
    await waitFor(() => expect(screen.getByText("Billing active")).not.toBeNull());
  });

  it("loads native billing status through the desktop API client", async () => {
    const api = makeApi(activeBilling);
    useConnection.setState({ api: api as never });

    render(<BillingSection />);

    await waitFor(() => expect(screen.getByText("Billing active")).not.toBeNull());
    expect(api.get).toHaveBeenCalledWith("/billing/status?trialOfferVersion=2", {
      headers: { "x-matrix-billing-default-plan": "1" },
    });
    expect(screen.getByText("Builder")).not.toBeNull();
    expect(screen.getByText("2 of 2")).not.toBeNull();
    expect(screen.queryByText("Default machine")).toBeNull();
    expect(screen.queryByText(/cpx\d+/i)).toBeNull();
  });

  it.each([[360, "6 hours"], [60, "60 minutes"]] as const)("shows the server's %s-minute Free sleep policy in Electron", async (idleSleepMinutes, label) => {
    const status = { ...activeBilling, entitlement: { ...activeBilling.entitlement,
      source: "free", planSlug: "matrix_free", maxRuntimeSlots: 1, includedRuntimeSlots: 1,
      addonRuntimeSlots: 0, portalAvailable: false,
    } };
    const api = makeApi(status);
    api.get.mockImplementation(async (path) => path === "/billing/offers?view=free-sleep" ? {
      free: { state: "unavailable", region: "eu", idleSleepMinutes },
      catalog: "current",
      observedAt: "2026-12-08T10:00:00Z",
    } : status);
    useConnection.setState({ api: api as never });
    render(<BillingSection />);
    expect(await screen.findByText(new RegExp(`sleeps after ${label} without use`))).toBeTruthy();
  });

  it("blocks resuming a saved checkout whose pair is missing from desktop offers", async () => {
    const status = {
      access: { runtimeProxyAllowed: false, reason: "no_entitlement" },
      entitlement: null,
      trialOffer: { eligible: false, durationDays: 3 },
      activeCheckout: {
        status: "open", planSlug: "matrix_max", interval: "monthly",
        regionSlug: "region_fsn1", developerTools: [],
      },
    };
    const api = makeApi(status);
    api.get.mockImplementation(async (path) => path === "/billing/offers" ? {
      free: { state: "open", region: "eu" },
      catalog: "studio-v2",
      observedAt: "2026-12-08T10:00:00Z",
      machines: [{ planSlug: "matrix_starter", regionSlug: "region_fsn1", memoryGb: 8 }],
    } : status);
    useConnection.setState({ api: api as never });
    render(<BillingSection />);
    await screen.findByText("Billing required");
    const resume = screen.getByRole<HTMLButtonElement>("button", { name: "Resume checkout" });
    expect(resume.disabled).toBe(true);
    fireEvent.click(resume);
    expect(api.post).not.toHaveBeenCalled();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Choose different options" }).disabled).toBe(false);
  });

  it("opens the billing portal through the platform billing route", async () => {
    const api = makeApi(activeBilling);
    useConnection.setState({ api: api as never });

    render(<BillingSection />);
    await waitFor(() => expect(screen.getByText("Billing active")).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /Manage billing/i }));

    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/billing/portal", {}));
    expect(window.operator.invoke).toHaveBeenCalledWith("shell:open-external", {
      url: "https://billing.stripe.test/session",
    });
  });

  it("explains missing billing linkage instead of hiding management", async () => {
    const api = makeApi({
      ...activeBilling,
      entitlement: { ...activeBilling.entitlement, source: "override", portalAvailable: false },
    });
    useConnection.setState({ api: api as never });
    render(<BillingSection />);
    await waitFor(() => expect(screen.getByText("Billing active")).not.toBeNull());

    const button = screen.getByRole("button", { name: /Manage billing/i }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByText(/no linked billing customer/)).not.toBeNull();
    fireEvent.click(button);
    expect(api.post).not.toHaveBeenCalled();
  });

  it("explains an unavailable portal without calling a paid account internal", async () => {
    useConnection.setState({ api: makeApi({
      ...activeBilling,
      entitlement: { ...activeBilling.entitlement, portalAvailable: false },
    }) as never });
    render(<BillingSection />);
    await waitFor(() => expect(screen.getByText("Billing active")).not.toBeNull());

    expect((screen.getByRole("button", { name: /Manage billing/i }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Billing management is not available for this account yet/)).not.toBeNull();
    expect(screen.queryByText(/no linked billing customer/)).toBeNull();
  });

  it("disables management while refreshing and explains a failed status check", async () => {
    const api = makeApi(activeBilling);
    useConnection.setState({ api: api as never });
    render(<BillingSection />);
    expect((screen.getByRole("button", { name: /Manage billing/i }) as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect(screen.getByText("Billing active")).not.toBeNull());
    let rejectRefresh!: (reason: Error) => void;
    api.get.mockImplementationOnce(() => new Promise((_, reject) => { rejectRefresh = reject; }));
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    const button = screen.getByRole("button", { name: /Manage billing/i }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(api.post).not.toHaveBeenCalled();
    rejectRefresh(new Error("status unavailable"));
    await waitFor(() => expect(screen.getByText(/Refresh your billing status/)).not.toBeNull());
    expect(button.disabled).toBe(true);
    expect(screen.queryByText(/no linked billing customer/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(button.disabled).toBe(false));
  });

  it("prevents duplicate portal requests while opening the browser", async () => {
    let finishOpening!: () => void;
    vi.mocked(window.operator.invoke).mockImplementation(() => new Promise<void>((resolve) => {
      finishOpening = resolve;
    }));
    const api = makeApi(activeBilling);
    useConnection.setState({ api: api as never });
    render(<BillingSection />);
    await waitFor(() => expect(screen.getByText("Billing active")).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /Manage billing/i }));
    await waitFor(() => expect(window.operator.invoke).toHaveBeenCalled());
    const opening = screen.getByRole("button", { name: /Opening/i }) as HTMLButtonElement;
    expect(opening.disabled).toBe(true);
    fireEvent.click(opening);
    expect(api.post).toHaveBeenCalledTimes(1);
    finishOpening();
    await waitFor(() => expect((screen.getByRole("button", { name: /Manage billing/i }) as HTMLButtonElement).disabled).toBe(false));
  });

  it.each(["request", "redirect", "browser"])("shows a safe retryable error for a %s failure", async (failure) => {
    const api = makeApi(activeBilling);
    if (failure === "request") api.post.mockRejectedValueOnce(new Error("private provider detail"));
    if (failure === "redirect") api.post.mockResolvedValueOnce({ url: "javascript:alert(1)" });
    if (failure === "browser") vi.mocked(window.operator.invoke).mockRejectedValueOnce(new Error("private filesystem path"));
    useConnection.setState({ api: api as never });
    render(<BillingSection />);
    await waitFor(() => expect(screen.getByText("Billing active")).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /Manage billing/i }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Billing portal is unavailable. Try again in a moment."));
    expect((screen.getByRole("button", { name: /Manage billing/i }) as HTMLButtonElement).disabled).toBe(false);
    if (failure !== "browser") expect(window.operator.invoke).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Manage billing/i }));
    await waitFor(() => expect(window.operator.invoke).toHaveBeenCalledWith("shell:open-external", {
      url: "https://billing.stripe.test/session",
    }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("defaults to the eligible Starter trial and removes the offer on selecting Builder", async () => {
    const api = makeApi({
      access: { runtimeProxyAllowed: false, reason: "no_entitlement" },
      entitlement: null,
      trialOffer: { eligible: true, durationDays: 7, eligiblePlanSlugs: ["matrix_starter"] },
    });
    useConnection.setState({ api: api as never });
    render(<BillingSection />);
    await screen.findByRole("button", { name: "Start 7-day trial" });
    expect((screen.getByRole("combobox", { name: "Plan" }) as HTMLSelectElement).value).toBe("matrix_starter");
    expect(screen.getByText("$0 today")).toBeTruthy();
    expect(screen.getByText(/permanently deleted.*7 days after.*trial ends/)).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox", { name: "Plan" }), { target: { value: "matrix_builder" } });
    expect(screen.getByRole("button", { name: "Continue to checkout" })).toBeTruthy();
    expect(screen.queryByText("$0 today")).toBeNull();
    expect(screen.queryByText(/permanently deleted.*7 days after/)).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "Plan" }), { target: { value: "matrix_starter" } });
    fireEvent.click(screen.getByRole("button", { name: "Start 7-day trial" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/billing/checkout", {
      planSlug: "matrix_starter", interval: "monthly", regionSlug: "region_fsn1",
    }));
  });

  it("clears an unavailable plan after a region change and submits only an offered pair", async () => {
    const status = {
      access: { runtimeProxyAllowed: false, reason: "no_entitlement" },
      entitlement: null,
      trialOffer: { eligible: false, durationDays: 3 },
    };
    const api = makeApi(status);
    api.get.mockImplementation(async (path?: string) => path === "/billing/offers" ? {
      free: { state: "open", region: "eu" },
      catalog: "studio-v2",
      observedAt: "2026-12-08T10:00:00Z",
      machines: [
        { planSlug: "matrix_builder", regionSlug: "region_fsn1", memoryGb: 32 },
        { planSlug: "matrix_starter", regionSlug: "region_ash", memoryGb: 8 },
      ],
    } : status);
    useConnection.setState({ api: api as never });
    render(<BillingSection />);
    await screen.findByText("Billing required");
    const plan = screen.getByRole<HTMLSelectElement>("combobox", { name: "Plan" });
    fireEvent.change(plan, { target: { value: "matrix_builder" } });
    const pay = screen.getByRole<HTMLButtonElement>("button", { name: "Continue to checkout" });
    expect(pay.disabled).toBe(false);

    fireEvent.click(screen.getByText(/Server location ·/));
    fireEvent.change(screen.getByRole("combobox", { name: "Change server location" }), {
      target: { value: "region_ash" },
    });
    expect(pay.disabled).toBe(true);
    expect(plan.value).toBe("");
    expect(screen.getByRole<HTMLOptionElement>("option", { name: /Builder/ }).disabled).toBe(true);
    fireEvent.click(pay);
    expect(api.post).not.toHaveBeenCalled();

    fireEvent.change(plan, { target: { value: "matrix_starter" } });
    fireEvent.click(pay);
    await waitFor(() => expect(api.post).toHaveBeenCalledOnce());
    expect(api.post).toHaveBeenCalledWith("/billing/checkout", {
      planSlug: "matrix_starter", interval: "monthly", regionSlug: "region_ash",
    });
  });

  it("shows a selectable waitlist address without opening an external link when Builder is full", async () => {
    const api = makeApi({
      access: { runtimeProxyAllowed: false, reason: "no_entitlement" },
      entitlement: null,
      trialOffer: { eligible: false, durationDays: 3 },
    });
    api.post.mockRejectedValueOnce(new AppError("server", { httpStatus: 409, detail: "builder_waitlist" }));
    useConnection.setState({ api: api as never });
    render(<BillingSection />);
    await screen.findByText("Billing required");
    fireEvent.change(screen.getByRole("combobox", { name: "Plan" }), { target: { value: "matrix_builder" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue to checkout" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Builder is full right now");
    expect(alert.textContent).toMatch(/Join the waitlist.*support@matrix-os\.com/);
    expect(within(alert).queryByRole("link")).toBeNull();
    expect(window.operator.invoke).not.toHaveBeenCalledWith("shell:open-external", expect.anything());
  });

  it("selects Starter when billing status defaults past the waitlisted Builder", async () => {
    useConnection.setState({ api: makeApi({
      access: { runtimeProxyAllowed: false, reason: "no_entitlement" },
      entitlement: null,
      trialOffer: { eligible: false, durationDays: 3, defaultPlanSlug: "matrix_starter" },
    }) as never });

    render(<BillingSection />);

    const plan = await screen.findByRole<HTMLSelectElement>("combobox", { name: "Plan" });
    expect(plan.value).toBe("matrix_starter");
    expect(screen.getByRole("button", { name: "Continue to checkout" })).toBeTruthy();
  });

  it("shows fourteen Starter days and three Builder days without offering Max", async () => {
    useConnection.setState({ api: makeApi({
      access: { runtimeProxyAllowed: false, reason: "no_entitlement" }, entitlement: null,
      trialOffer: { eligible: true, durationDays: 3,
        eligiblePlanSlugs: ["matrix_starter", "matrix_builder", "matrix_max"],
        durationDaysByPlan: { matrix_starter: 14, matrix_builder: 3, matrix_max: 3 } },
    }) as never });
    render(<BillingSection />);
    await screen.findByRole("button", { name: "Start 14-day trial" });
    fireEvent.change(screen.getByRole("combobox", { name: "Plan" }), { target: { value: "matrix_builder" } });
    expect(screen.getByRole("button", { name: "Start 3-day trial" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /Max/ })).toBeNull();
    expect(screen.getByText("$0 today")).toBeTruthy();
  });

  it("preserves a reserved legacy Builder trial", async () => {
    useConnection.setState({ api: makeApi({
      access: { runtimeProxyAllowed: false, reason: "no_entitlement" },
      entitlement: null,
      trialOffer: { eligible: true, durationDays: 3, eligiblePlanSlugs: ["matrix_builder"] },
    }) as never });
    render(<BillingSection />);
    await screen.findByRole("button", { name: "Start 3-day trial" });
    fireEvent.change(screen.getByRole("combobox", { name: "Plan" }), { target: { value: "matrix_starter" } });
    expect(screen.getByRole("button", { name: "Continue to checkout" })).toBeTruthy();
    expect(screen.queryByText("$0 today")).toBeNull();
  });

  it("starts checkout with the selected native billing options", async () => {
    const api = makeApi({
      access: { runtimeProxyAllowed: false, reason: "no_entitlement" },
      entitlement: null,
      trialOffer: { eligible: true, durationDays: 3 },
    });
    useConnection.setState({ api: api as never });

    render(<BillingSection />);
    await waitFor(() => expect(screen.getByText("Billing required")).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /Continue to checkout|Start 3-day trial/i }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith(
        "/billing/checkout",
        { planSlug: "matrix_builder", interval: "monthly", regionSlug: "region_fsn1" },
      ),
    );
    expect(window.operator.invoke).toHaveBeenCalledWith("shell:open-external", {
      url: "https://checkout.stripe.test/session",
    });
    expect(screen.queryByRole("option", { name: "Annual" })).toBeNull();
    fireEvent.click(screen.getByText(/Server location/));
    expect(screen.getByRole("option", { name: "🇺🇸 Ashburn, Virginia" })).not.toBeNull();
  });

  it("restores, resumes, and abandons the authoritative open checkout", async () => {
    const activeCheckout = {
      status: "open",
      planSlug: "matrix_builder",
      interval: "annual",
      regionSlug: "region_nbg1",
      developerTools: ["codex", "pi"],
    };
    const api = makeApi({
      access: { runtimeProxyAllowed: false, reason: "no_entitlement" },
      entitlement: null,
      trialOffer: { eligible: true, durationDays: 3,
        eligiblePlanSlugs: ["matrix_starter", "matrix_builder", "matrix_max"],
        durationDaysByPlan: { matrix_starter: 14, matrix_builder: 3, matrix_max: 3 } },
      activeCheckout,
    });
    api.post.mockImplementation(async (path: string) => path === "/billing/checkout/abandon"
      ? { abandoned: true }
      : { url: "https://checkout.stripe.test/resume" });
    useConnection.setState({ api: api as never });

    render(<BillingSection />);

    await waitFor(() => expect(screen.getByRole("button", { name: /Resume checkout/i })).not.toBeNull());
    expect((screen.getByRole("combobox", { name: "Plan" }) as HTMLSelectElement).value).toBe("matrix_builder");
    expect((screen.getByRole("combobox", { name: "Plan" }) as HTMLSelectElement).disabled).toBe(true);
    expect(screen.getByText(/3-day free trial/)).toBeTruthy();
    expect(screen.queryByText(/14-day free trial/)).toBeNull();
    expect(screen.getByText("Annual")).not.toBeNull();
    expect(screen.getByText("Codex, Pi")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Resume checkout/i }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/billing/checkout", {
      planSlug: "matrix_builder",
      interval: "annual",
      regionSlug: "region_nbg1",
      developerTools: ["codex", "pi"],
    }));
    expect(window.operator.invoke).toHaveBeenCalledWith("shell:open-external", {
      url: "https://checkout.stripe.test/resume",
    });

    fireEvent.click(screen.getByRole("button", { name: /Choose different options/i }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(
      "/billing/checkout/abandon",
      { runtimeSlot: "primary" },
    ));
  });

  it("refreshes checkout recovery after opening Stripe and when the app regains focus", async () => {
    const noBilling = {
      access: { runtimeProxyAllowed: false, reason: "no_entitlement" },
      entitlement: null,
      trialOffer: { eligible: true, durationDays: 3 },
      activeCheckout: null,
    };
    const openCheckout = {
      ...noBilling,
      activeCheckout: {
        status: "open",
        planSlug: "matrix_builder",
        interval: "monthly",
        regionSlug: "region_fsn1",
        developerTools: ["codex"],
      },
    };
    const readStatus = vi.fn().mockResolvedValueOnce(noBilling).mockResolvedValue(openCheckout);
    const api = makeApi(noBilling);
    api.get.mockImplementation(async (path) => path?.startsWith("/billing/status") ? readStatus() : null);
    useConnection.setState({ api: api as never });

    render(<BillingSection />);
    await screen.findByText("Billing required");
    fireEvent.click(screen.getByRole("button", { name: "Start 3-day trial" }));

    expect(await screen.findByRole("button", { name: /Resume checkout/i })).not.toBeNull();
    expect(readStatus).toHaveBeenCalledTimes(2);

    fireEvent.focus(window);
    await waitFor(() => expect(readStatus).toHaveBeenCalledTimes(3));
  });

  it("ignores an older focus refresh after abandonment returns newer state", async () => {
    const openCheckout = {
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
    };
    const releasedCheckout = { ...openCheckout, activeCheckout: null };
    let resolveOlderRead!: (value: unknown) => void;
    const readStatus = vi.fn()
      .mockResolvedValueOnce(openCheckout)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveOlderRead = resolve; }))
      .mockResolvedValueOnce(releasedCheckout);
    const api = makeApi(openCheckout);
    api.get.mockImplementation(async (path) => path?.startsWith("/billing/status") ? readStatus() : null);
    api.post.mockResolvedValueOnce({ abandoned: true });
    useConnection.setState({ api: api as never });

    render(<BillingSection />);
    await screen.findByRole("button", { name: /Resume checkout/i });
    fireEvent.focus(window);
    await waitFor(() => expect(readStatus).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("button", { name: /Choose different options/i }));

    await screen.findByRole("button", { name: "Start 3-day trial" });
    resolveOlderRead(openCheckout);
    await waitFor(() => expect(readStatus).toHaveBeenCalledTimes(3));
    expect(screen.queryByRole("button", { name: /Resume checkout/i })).toBeNull();
  });

  it.each([
    { selection: "suggested Asia location", explicitRegion: null, expectedRegion: "region_hil" },
    { selection: "explicit EU location over the Asia suggestion", explicitRegion: "region_fsn1", expectedRegion: "region_fsn1" },
    { selection: "explicit Finland location over the Asia suggestion", explicitRegion: "region_hel1", expectedRegion: "region_hel1" },
  ])("checks out with the $selection", async ({ explicitRegion, expectedRegion }) => {
    mockBrowserTimeZone("Asia/Shanghai");
    const api = makeApi({
      access: { runtimeProxyAllowed: false, reason: "no_entitlement" },
      entitlement: null,
      trialOffer: { eligible: true, durationDays: 3 },
    });
    useConnection.setState({ api: api as never });

    render(<BillingSection />);
    await screen.findByText("Billing required");
    expect(screen.getByText(/Server location/).textContent).toContain("Hillsboro, Oregon");
    if (explicitRegion) {
      fireEvent.click(screen.getByText(/Server location/));
      fireEvent.change(screen.getByRole("combobox", { name: "Change server location" }), {
        target: { value: explicitRegion },
      });
    }
    fireEvent.click(screen.getByRole("button", { name: /Continue to checkout|Start 3-day trial/i }));

    await waitFor(() => expect(api.post).toHaveBeenCalledWith(
      "/billing/checkout",
      { planSlug: "matrix_builder", interval: "monthly", regionSlug: expectedRegion },
    ));
    expect(window.operator.invoke).toHaveBeenCalledWith("shell:open-external", {
      url: "https://checkout.stripe.test/session",
    });
  });

  it("suggests Helsinki to a browser in Finland and checks out there", async () => {
    mockBrowserTimeZone("Europe/Helsinki");
    const api = makeApi({
      access: { runtimeProxyAllowed: false, reason: "no_entitlement" },
      entitlement: null,
      trialOffer: { eligible: true, durationDays: 3 },
    });
    useConnection.setState({ api: api as never });

    render(<BillingSection />);
    await screen.findByText("Billing required");
    expect(screen.getByText(/Server location/).textContent).toContain("Helsinki, Finland");
    fireEvent.click(screen.getByRole("button", { name: /Continue to checkout|Start 3-day trial/i }));

    await waitFor(() => expect(api.post).toHaveBeenCalledWith(
      "/billing/checkout",
      { planSlug: "matrix_builder", interval: "monthly", regionSlug: "region_hel1" },
    ));
  });

  it("keeps the billing portal available for locked Stripe subscriptions", async () => {
    const api = makeApi({
      access: { runtimeProxyAllowed: false, reason: "payment_required" },
      entitlement: { ...activeBilling.entitlement, status: "past_due" },
      trialOffer: { eligible: false, durationDays: 3 },
    });
    useConnection.setState({ api: api as never });

    render(<BillingSection />);
    await waitFor(() => expect(screen.getByText("Billing required")).not.toBeNull());

    expect(screen.getByRole("button", { name: /Manage billing/i })).not.toBeNull();
    expect(screen.getByRole("button", { name: /Continue to checkout|Start 3-day trial/i })).not.toBeNull();
  });
});
