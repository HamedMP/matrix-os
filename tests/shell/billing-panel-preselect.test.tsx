// @vitest-environment jsdom

import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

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

  it("preselects Starter when publicMetadata.selectedPlan is matrix_starter", async () => {
    const { BillingSection } = await loadBillingSection("matrix_starter");

    render(<BillingSection />);

    await waitFor(() => expect(screen.getByTestId("billing-configurator-layout")).toBeTruthy());

    const starterButton = screen.getByRole("button", { name: /Starter/ });
    expect(starterButton.getAttribute("aria-pressed")).toBe("true");
    const builderButton = screen.getByRole("button", { name: /Builder/ });
    expect(builderButton.getAttribute("aria-pressed")).toBe("false");
  });

  it("defaults to Builder profile when publicMetadata has no selectedPlan", async () => {
    const { BillingSection } = await loadBillingSection();

    render(<BillingSection />);

    await waitFor(() => expect(screen.getByTestId("billing-configurator-layout")).toBeTruthy());

    const builderButton = screen.getByRole("button", { name: /Builder/ });
    expect(builderButton.getAttribute("aria-pressed")).toBe("true");

    const starterButton = screen.getByRole("button", { name: /Starter/ });
    expect(starterButton.getAttribute("aria-pressed")).toBe("false");
  });

  it("falls back to Builder for a saved Max preference when Max sales are closed", async () => {
    const { BillingSection } = await loadBillingSection("matrix_max");
    render(<BillingSection />);
    await screen.findByTestId("billing-configurator-layout");

    expect(screen.getByRole("button", { name: /Builder/ }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("button", { name: /Max/ })).toBeNull();
  });
});
