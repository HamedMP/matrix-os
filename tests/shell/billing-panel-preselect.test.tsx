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

  it.each([
    { metadata: "matrix_max", selected: "Starter", other: "Builder" },
    { metadata: "matrix_starter", selected: "Starter", other: "Builder" },
    { metadata: undefined, selected: "Builder", other: "Starter" },
  ])("selects $selected for publicMetadata.selectedPlan=$metadata from the offered plans", async ({ metadata, selected, other }) => {
    const { BillingSection } = await loadBillingSection(metadata);
    render(<BillingSection />);

    await waitFor(() => expect(screen.getByTestId("billing-configurator-layout")).toBeTruthy());
    expect(screen.getByRole("button", { name: new RegExp(selected), pressed: true })).toBeTruthy();
    expect(screen.getByRole("button", { name: new RegExp(other), pressed: false })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Max/ })).toBeNull();
  });
});
