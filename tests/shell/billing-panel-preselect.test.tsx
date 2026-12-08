// @vitest-environment jsdom

import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function installClerkMock(selectedPlan?: string) {
  vi.doMock("@clerk/nextjs", () => ({
    useAuth: () => ({
      isLoaded: true,
      isSignedIn: true,
      userId: "user_123",
      has: () => false,
    }),
    useUser: () => ({
      user: {
        publicMetadata: selectedPlan ? { selectedPlan } : {},
      },
    }),
  }));
}

async function loadBillingSection(selectedPlan?: string) {
  vi.resetModules();
  installClerkMock(selectedPlan);
  return await import("../../shell/src/components/settings/sections/BillingSection.js");
}

describe("BillingPanel preselect from publicMetadata", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(JSON.stringify({ access: { runtimeProxyAllowed: false } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
  });

  afterEach(() => vi.unstubAllEnvs());

  it("keeps historical Max metadata out of the paid picker and shows the 64 GB contact link", async () => {
    const { BillingSection } = await loadBillingSection("matrix_max");

    render(<BillingSection />);

    await waitFor(() => expect(screen.getByTestId("billing-configurator-layout")).toBeTruthy());

    expect(screen.getByRole("button", { name: /Starter/, pressed: true })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Max/ })).toBeNull();
    expect(screen.getByRole("link", { name: /Contact us/ }).getAttribute("href"))
      .toBe("mailto:support@matrix-os.com?subject=64%20GB%20Matrix%20computer");
  });

  it("renders the 64 GB contact tile with shell theme color tokens", async () => {
    const { BillingSection } = await loadBillingSection();
    render(<BillingSection />);
    const contact = await screen.findByRole("link", { name: /Contact us/ });
    expect([...contact.classList]).toEqual(expect.arrayContaining(["border-border", "bg-card", "hover:border-success"]));
    const labels = [...contact.querySelectorAll(".text-card-foreground")];
    expect(labels.map((label) => label.textContent)).toEqual(["Need 64 GB?", "Contact us"]);
    expect(contact.querySelector(".text-muted-foreground")?.textContent).toBeTruthy();
  });

  it("defaults to Builder profile when publicMetadata has no selectedPlan", async () => {
    const { BillingSection } = await loadBillingSection();

    render(<BillingSection />);

    await waitFor(() => expect(screen.getByTestId("billing-configurator-layout")).toBeTruthy());

    expect(screen.getByRole("button", { name: /Builder/, pressed: true })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Starter/, pressed: false })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Max/ })).toBeNull();
  });

  it("preselects Starter when publicMetadata.selectedPlan is matrix_starter", async () => {
    const { BillingSection } = await loadBillingSection("matrix_starter");
    render(<BillingSection />);
    expect(await screen.findByRole("button", { name: /Starter/, pressed: true })).toBeTruthy();
  });

  it("blocks resuming a saved checkout whose pair is missing from Studio offers", async () => {
    vi.stubEnv("NEXT_PUBLIC_MATRIX_FLAGS", "all");
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => new Response(JSON.stringify(
      input === "/billing/offers" ? {
        free: { state: "open", region: "eu" },
        catalog: "studio-v2",
        observedAt: "2026-12-08T10:00:00Z",
        machines: [{ planSlug: "matrix_starter", regionSlug: "region_fsn1", memoryGb: 8 }],
      } : {
        access: { runtimeProxyAllowed: false },
        activeCheckout: {
          status: "open", planSlug: "matrix_max", interval: "monthly",
          regionSlug: "region_fsn1", developerTools: [],
        },
      },
    ), { headers: { "content-type": "application/json" } }));
    const { BillingSection } = await loadBillingSection();
    const onCheckoutIntent = vi.fn(() => false);
    render(<BillingSection mode="provisioning" onCheckoutIntent={onCheckoutIntent} />);
    await screen.findByRole("button", { name: /Starter.*8 GB/ });
    const resume = screen.getByRole<HTMLButtonElement>("button", { name: "Resume checkout" });
    expect(resume.disabled).toBe(true);
    fireEvent.click(resume);
    expect(onCheckoutIntent).not.toHaveBeenCalled();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Choose different options" }).disabled).toBe(false);
  });
});
